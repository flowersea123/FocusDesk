import AppKit
import Darwin
import WebKit

@_silgen_name("proc_pidpath") private func processPath(
  _ pid: Int32, _ buffer: UnsafeMutableRawPointer, _ size: UInt32
) -> Int32

private func inspect(_ value: String) throws {
  guard let pid = Int32(value), pid > 1 else { throw NSError(domain: "Inspector", code: 1) }
  let uid = Process()
  uid.executableURL = URL(fileURLWithPath: "/bin/ps")
  uid.arguments = ["-p", String(pid), "-o", "uid="]
  let pipe = Pipe()
  uid.standardOutput = pipe
  uid.standardError = FileHandle.nullDevice
  try uid.run()
  uid.waitUntilExit()
  let owner = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?
    .trimmingCharacters(in: .whitespacesAndNewlines)
  guard uid.terminationStatus == 0, owner == String(getuid()) else {
    throw NSError(domain: "Inspector", code: 2)
  }
  var executable = [UInt8](repeating: 0, count: 4096)
  guard processPath(pid, &executable, UInt32(executable.count)) > 0 else {
    throw NSError(domain: "Inspector", code: 3)
  }
  var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
  var size = 0
  guard sysctl(&mib, 3, nil, &size, nil, 0) == 0, size > 4, size <= 1_048_576 else {
    throw NSError(domain: "Inspector", code: 4)
  }
  var bytes = [UInt8](repeating: 0, count: size)
  guard sysctl(&mib, 3, &bytes, &size, nil, 0) == 0 else {
    throw NSError(domain: "Inspector", code: 5)
  }
  let argc = Int(bytes.withUnsafeBytes { $0.loadUnaligned(as: Int32.self) })
  guard argc > 0, argc < 256, let first = bytes[4..<size].firstIndex(of: 0) else {
    throw NSError(domain: "Inspector", code: 6)
  }
  var position = first + 1
  while position < size && bytes[position] == 0 { position += 1 }
  var argv: [String] = []
  for _ in 0..<argc {
    guard position < size, let end = bytes[position..<size].firstIndex(of: 0),
      end - position < 16_384,
      let text = String(bytes: bytes[position..<end], encoding: .utf8)
    else { throw NSError(domain: "Inspector", code: 7) }
    argv.append(text)
    position = end + 1
  }
  let exe = String(bytes: executable.prefix(while: { $0 != 0 }), encoding: .utf8) ?? ""
  let data = try JSONSerialization.data(withJSONObject: [
    "pid": Int(pid), "uid": Int(getuid()), "exe": exe, "argv": argv,
  ])
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
}

private func resources() -> URL {
  URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL.resolvingSymlinksInPath()
    .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Resources")
}
private func worker(_ arguments: [String]) -> Process {
  let resource = resources()
  let process = Process()
  process.executableURL = resource.appendingPathComponent("runtime/bin/node")
  process.arguments =
    [
      resource.appendingPathComponent("launcher/runtime.mjs").path, "--resources", resource.path,
      "--inspector",
      URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL.resolvingSymlinksInPath()
        .path,
    ] + arguments
  var env = ProcessInfo.processInfo.environment
  env.removeValue(forKey: "NODE_OPTIONS")
  env.removeValue(forKey: "NODE_PATH")
  process.environment = env
  return process
}

@MainActor
final class Workbench: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate,
  WKUIDelegate, WKDownloadDelegate
{
  var process: Process?, input: Pipe?, window: NSWindow?, web: WKWebView?, origin: URL?,
    buffer = Data(), downloads: [WKDownload] = []
  var terminating = false
  func applicationDidFinishLaunching(_ notification: Notification) {
    let menu = NSMenu()
    let item = NSMenuItem()
    menu.addItem(item)
    let app = NSMenu()
    item.submenu = app
    app.addItem(withTitle: "打开 FocusDesk", action: #selector(showWorkbench), keyEquivalent: "o")
      .target = self
    app.addItem(withTitle: "在浏览器打开", action: #selector(openBrowser), keyEquivalent: "b").target =
      self
    app.addItem(.separator())
    app.addItem(
      withTitle: "退出 FocusDesk", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    let editItem = NSMenuItem()
    menu.addItem(editItem)
    let edit = NSMenu(title: "编辑")
    editItem.submenu = edit
    for (title, action, key) in [
      ("撤销", "undo:", "z"), ("剪切", "cut:", "x"), ("复制", "copy:", "c"), ("粘贴", "paste:", "v"),
      ("全选", "selectAll:", "a"),
    ] { edit.addItem(withTitle: title, action: NSSelectorFromString(action), keyEquivalent: key) }
    NSApp.mainMenu = menu
    launch()
  }
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    showWorkbench()
    return false
  }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
  @objc func showWorkbench() { launch() }
  @objc func openBrowser() { if let origin { NSWorkspace.shared.open(origin) } }
  func launch() {
    if process?.isRunning == true {
      input?.fileHandleForWriting.write(Data("OPEN\n".utf8))
      return
    }
    let child = worker([])
    let output = Pipe()
    let errors = Pipe()
    let input = Pipe()
    self.process = child
    self.input = input
    child.standardOutput = output
    child.standardError = errors
    child.standardInput = input
    output.fileHandleForReading.readabilityHandler = { [weak self] file in
      let data = file.availableData
      guard !data.isEmpty else { return }
      Task { @MainActor in self?.received(data) }
    }
    errors.fileHandleForReading.readabilityHandler = { [weak self] file in
      let data = file.availableData
      guard !data.isEmpty else { return }
      Task { @MainActor in self?.received(data) }
    }
    child.terminationHandler = { [weak self] task in
      Task { @MainActor in
        output.fileHandleForReading.readabilityHandler = nil
        errors.fileHandleForReading.readabilityHandler = nil
        if self?.terminating == true {
          NSApp.reply(toApplicationShouldTerminate: true)
        } else if task.terminationStatus != 0 {
          self?.error("START_FAILED")
        }
      }
    }
    do { try child.run() } catch { self.error("START_FAILED") }
  }
  func received(_ data: Data) {
    buffer.append(data)
    while let end = buffer.firstIndex(of: 10) {
      let line = buffer.subdata(in: 0..<end)
      buffer.removeSubrange(0...end)
      guard let message = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any] else {
        continue
      }
      if message["event"] as? String == "error" {
        error(message["code"] as? String ?? "START_FAILED")
      }
      if message["event"] as? String == "ready", let address = message["url"] as? String,
        let url = URL(string: address),
        url.scheme == "http", url.host == "127.0.0.1", url.path == "/", url.user == nil,
        url.password == nil
      {
        origin = url
        display(url)
      }
    }
  }
  func display(_ url: URL) {
    if window == nil {
      let config = WKWebViewConfiguration()
      config.websiteDataStore = .default()
      let view = WKWebView(frame: .zero, configuration: config)
      view.navigationDelegate = self
      view.uiDelegate = self
      let frame = NSRect(x: 0, y: 0, width: 1200, height: 800)
      let panel = NSWindow(
        contentRect: frame, styleMask: [.titled, .closable, .miniaturizable, .resizable],
        backing: .buffered, defer: false)
      panel.isReleasedWhenClosed = false
      panel.title = "FocusDesk"
      panel.contentView = view
      panel.delegate = self
      panel.setFrameAutosaveName("FocusDeskWorkbench")
      panel.center()
      window = panel
      web = view
    }
    web?.load(URLRequest(url: url))
    window?.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }
  func local(_ url: URL) -> Bool {
    guard let origin else { return false }
    if url.scheme == "about" { return url.absoluteString == "about:blank" }
    if url.scheme == "blob" { return url.absoluteString.hasPrefix("blob:" + origin.absoluteString) }
    return url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port
  }
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url else {
      decisionHandler(.cancel)
      return
    }
    if local(url) {
      decisionHandler(action.shouldPerformDownload ? .download : .allow)
    } else {
      if ["http", "https", "mailto"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
      decisionHandler(.cancel)
    }
  }
  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for action: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if let url = action.request.url, ["http", "https", "mailto"].contains(url.scheme ?? "") {
      NSWorkspace.shared.open(url)
    }
    return nil
  }
  func webView(
    _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) { decisionHandler(response.canShowMIMEType ? .allow : .download) }
  func webView(
    _ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload
  ) {
    download.delegate = self
    downloads.append(download)
  }
  func webView(
    _ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload
  ) {
    download.delegate = self
    downloads.append(download)
  }
  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
    completionHandler: @escaping (URL?) -> Void
  ) {
    let panel = NSSavePanel()
    panel.nameFieldStringValue = URL(fileURLWithPath: suggestedFilename).lastPathComponent
    panel.begin { result in completionHandler(result == .OK ? panel.url : nil) }
  }
  func downloadDidFinish(_ download: WKDownload) { downloads.removeAll { $0 === download } }
  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    downloads.removeAll { $0 === download }
  }
  func webView(
    _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void
  ) {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.canChooseFiles = true
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.begin { result in completionHandler(result == .OK ? panel.urls : nil) }
  }
  func webView(
    _ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
    initiatedByFrame: WKFrameInfo, completionHandler: @escaping () -> Void
  ) {
    let alert = NSAlert()
    alert.messageText = "FocusDesk"
    alert.informativeText = message
    alert.runModal()
    completionHandler()
  }
  func webView(
    _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void
  ) {
    let alert = NSAlert()
    alert.messageText = "FocusDesk"
    alert.informativeText = message
    alert.addButton(withTitle: "确定")
    alert.addButton(withTitle: "取消")
    completionHandler(alert.runModal() == .alertFirstButtonReturn)
  }
  func error(_ code: String) {
    guard !terminating else { return }
    let alert = NSAlert()
    alert.messageText = "无法打开 FocusDesk"
    alert.informativeText =
      [
        "PORT_IN_USE": "工作台地址已被其他程序占用。FocusDesk 没有打开该网页。",
        "SERVICE_NOT_FOCUSDESK": "无法核实该本机服务属于 FocusDesk，已保留原服务。",
        "EXISTING_HELPER_REQUIRES_REVIEW": "现有录屏助手已保留，需要核实其版本。",
        "PACKAGE_INVALID": "应用文件不完整，请重新复制完整的 FocusDesk.app。",
        "INSTALL_BINDING_INVALID": "本机资料库位置无法核实，现有资料未改动。",
      ][code] ?? "工作台暂时未能启动。现有资料和录屏授权未改动。"
    alert.runModal()
  }
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard let process, process.isRunning else { return .terminateNow }
    terminating = true
    input?.fileHandleForWriting.write(Data("STOP\n".utf8))
    DispatchQueue.main.asyncAfter(deadline: .now() + 10) {
      if process.isRunning { process.terminate() }
      NSApp.reply(toApplicationShouldTerminate: true)
    }
    return .terminateLater
  }
}

@main struct FocusDeskMain {
  static func main() {
    let args = Array(CommandLine.arguments.dropFirst())
    if args.first == "--inspect-process", args.count == 2 {
      do { try inspect(args[1]) } catch { exit(1) }
      return
    }
    if args.contains("--headless") || args.contains("--no-open") || args.contains("--probe")
      || args.contains("--initialize-only")
    {
      let process = worker(args.filter { $0 != "--headless" && $0 != "--no-open" })
      process.standardInput = FileHandle.standardInput
      process.standardOutput = FileHandle.standardOutput
      process.standardError = FileHandle.standardError
      do {
        try process.run()
        signal(SIGTERM, SIG_IGN)
        signal(SIGINT, SIG_IGN)
        let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
        term.setEventHandler { process.terminate() }
        term.resume()
        let interrupt = DispatchSource.makeSignalSource(signal: SIGINT, queue: .global())
        interrupt.setEventHandler { process.interrupt() }
        interrupt.resume()
        process.waitUntilExit()
        exit(process.terminationStatus)
      } catch { exit(1) }
    }
    let app = NSApplication.shared
    let delegate = Workbench()
    app.setActivationPolicy(.regular)
    app.delegate = delegate
    withExtendedLifetime(delegate) { app.run() }
  }
}
