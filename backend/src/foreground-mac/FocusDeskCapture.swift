import AppKit
import Carbon.HIToolbox
import CoreGraphics
import CryptoKit
import Darwin
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

private let permissionMessage = "请在「系统设置 → 隐私与安全性 → 屏幕与系统音频录制（或屏幕录制）」中允许 FocusDesk Capture，然后回到面板重新开始。"

struct FrontWindow: Equatable {
    let pid: pid_t
    let window: CGWindowID
    let app: String
    let appKey: String
    let title: String
    let rect: CGRect
    let occluders: [CGRect]
    let dockSurfaces: [CGRect]
}

func cleanTitle(_ text: String) -> String {
    text.components(separatedBy: .controlCharacters).joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
}

func protectedApp(_ bundle: String, _ name: String) -> Bool {
    let id = bundle.lowercased(), name = name.lowercased()
    let privateIDs = ["app.focusdesk.", "com.apple.loginwindow", "com.apple.screensaver", "com.apple.securityagent",
                      "com.apple.keychainaccess", "com.apple.passwords", "com.apple.localauthentication", "com.1password",
                      "com.agilebits.", "com.bitwarden.", "com.bitwarden", "org.keepass", "org.keepassxc.",
                      "com.dashlane", "com.lastpass", "com.sinew.", "me.proton.pass", "com.proton.pass", "com.enpass"]
    let names = ["1password", "bitwarden", "keepass", "keychain access", "passwords", "dashlane",
                 "lastpass", "enpass", "proton pass", "钥匙串访问", "密码管理器", "屏幕保护程序", "loginwindow"]
    return privateIDs.contains(where: id.hasPrefix) || names.contains(where: name.contains) || ["密码", "focusdesk", "focusdesk capture"].contains(name)
}

func protectedTitle(_ title: String) -> Bool {
    let lower = title.lowercased()
    let ownPages = ["focusdesk · 今日概览", "focusdesk · 设备连接", "outlook 邮箱 · focusdesk"]
    if ownPages.contains(where: { lower == $0 || lower.hasPrefix($0 + " - ") || lower.hasPrefix($0 + " — ") }) { return true }
    return ["1password", "bitwarden", "keepass", "password manager", "钥匙串访问", "密码管理", "proton pass", "lastpass", "dashlane", "enpass"].contains(where: lower.contains)
}

/// WindowServer lists front to back. Never substitute a normal window behind another app.
func selectWindow(pid: pid_t, name: String, bundle: String, windows: [[String: Any]],
                  isSystemDock: (pid_t) -> Bool = { _ in false }) -> FrontWindow? {
    guard let key = captureAppKey(name), !protectedApp(bundle, key) else { return nil }
    var occluders: [CGRect] = [], dockSurfaces: [CGRect] = []
    for row in windows {
        if (row[kCGWindowIsOnscreen as String] as? Bool) == false ||
            (row[kCGWindowAlpha as String] as? NSNumber)?.doubleValue == 0 { continue }
        guard let owner = row[kCGWindowOwnerPID as String] as? NSNumber,
              let level = row[kCGWindowLayer as String] as? NSNumber,
              let bounds = row[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: bounds), !rect.isInfinite else { return nil }
        if rect.isEmpty { continue }
        let title = cleanTitle(row[kCGWindowName as String] as? String ?? "")
        if level.intValue > 0 {
            if owner.int32Value == pid && protectedTitle(title) { return nil }
            // The Dock can publish a display-sized, mostly transparent event surface.
            // Keep ordinary Dock windows and every other overlay in the hard exclusion set.
            if level.intValue == CGWindowLevelForKey(.dockWindow), title == "Dock",
               rect.width >= 500, rect.height >= 500, isSystemDock(owner.int32Value) {
                dockSurfaces.append(rect)
            } else { occluders.append(rect) }
            continue
        }
        guard level.intValue == 0, owner.int32Value == pid,
              let number = row[kCGWindowNumber as String] as? NSNumber,
              let sharing = row[kCGWindowSharingState as String] as? NSNumber, sharing.intValue != 0,
              !protectedTitle(title) else { return nil }
        // Chrome can layer a small auxiliary window ahead of its document at the same level.
        if rect.width < 64 || rect.height < 40 {
            occluders.append(rect)
            continue
        }
        return FrontWindow(pid: pid, window: number.uint32Value, app: name, appKey: key, title: title, rect: rect,
                           occluders: occluders.filter { $0.intersects(rect) },
                           dockSurfaces: dockSurfaces.filter { $0.intersects(rect) })
    }
    return nil
}

struct VisibleRegion: Equatable {
    let displayIndex: Int
    let rect: CGRect  // global WindowServer points, with a top-left origin
}

/// Find a single clear rectangle. A floating toolbar must not split the clear body below it into columns.
func visibleRegion(of window: FrontWindow, on displays: [CGRect], includeDock: Bool = true) -> VisibleRegion? {
    let covers = includeDock ? window.occluders + window.dockSurfaces : window.occluders
    var best: VisibleRegion?
    func consider(_ piece: CGRect, display: Int) {
        let partial = piece != window.rect
        guard piece.width >= (partial ? 132 : 64), piece.height >= (partial ? 84 : 40) else { return }
        // Round inwards so logical-to-pixel scaling cannot include a neighbouring window.
        let rect = partial ? piece.insetBy(dx:2,dy:2).inwardIntegral : piece
        guard !partial || (rect.width >= 128 && rect.height >= 80) else { return }
        if let best, best.rect.width * best.rect.height >= rect.width * rect.height { return }
        best = VisibleRegion(displayIndex:display, rect:rect)
    }
    for (index, display) in displays.enumerated() {
        let bounds = display.intersection(window.rect)
        guard !bounds.isEmpty else { continue }
        let cuts = covers.map { bounds.intersection($0) }.filter { !$0.isEmpty }.sorted { $0.minY < $1.minY }
        if cuts.isEmpty { consider(bounds, display:index); continue }

        // A maximal clear rectangle starts at the screen/window boundary or just below a cover.
        // Sweep down from each such edge. The surviving horizontal spans are clear for its entire height.
        let tops = Set([bounds.minY] + cuts.map { $0.maxY }).sorted()
        for top in tops where bounds.maxY - top >= 84 {
            var spans = [bounds.minX...bounds.maxX]
            func considerSpans(until bottom: CGFloat) {
                guard bottom - top >= 84 else { return }
                for span in spans {
                    consider(CGRect(x:span.lowerBound,y:top,width:span.upperBound-span.lowerBound,height:bottom-top),display:index)
                }
            }
            for cut in cuts where cut.maxY > top {
                considerSpans(until:cut.minY)
                spans = spans.flatMap { span -> [ClosedRange<CGFloat>] in
                    if cut.maxX <= span.lowerBound || cut.minX >= span.upperBound { return [span] }
                    var remaining: [ClosedRange<CGFloat>] = []
                    if cut.minX - span.lowerBound >= 132 { remaining.append(span.lowerBound...cut.minX) }
                    if span.upperBound - cut.maxX >= 132 { remaining.append(cut.maxX...span.upperBound) }
                    return remaining
                }
                if spans.isEmpty { break }
            }
            considerSpans(until:bounds.maxY)
        }
    }
    return best
}

/// WindowServer hit testing checks ownership without requesting Accessibility permission or generating input.
func ownsRegion(_ rect: CGRect, hit: (CGPoint) -> Bool) -> Bool {
    for x in [0.02, 0.5, 0.98] {
        for y in [0.02, 0.5, 0.98] {
            if !hit(CGPoint(x:rect.minX + rect.width * x, y:rect.minY + rect.height * y)) { return false }
        }
    }
    return true
}

@MainActor private func windowOwnsRegion(_ window: CGWindowID, _ rect: CGRect) -> Bool {
    let mainHeight = CGDisplayBounds(CGMainDisplayID()).height
    return ownsRegion(rect) { point in
        let cocoaPoint = CGPoint(x:point.x,y:mainHeight-point.y)
        return NSWindow.windowNumber(at:cocoaPoint,belowWindowWithWindowNumber:0) == Int(window)
    }
}

@MainActor private func usableFrame(_ display: SCDisplay) -> CGRect {
    guard let screen = NSScreen.screens.first(where: {
        ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == display.displayID
    }) else { return .null }
    let rect = screen.visibleFrame
    let global = CGRect(x:rect.minX,y:CGDisplayBounds(CGMainDisplayID()).height-rect.maxY,width:rect.width,height:rect.height)
    return display.frame.intersection(global)
}

private extension CGRect {
    var inwardIntegral: CGRect {
        CGRect(x:ceil(minX),y:ceil(minY),width:max(0,floor(maxX)-ceil(minX)),height:max(0,floor(maxY)-ceil(minY)))
    }
}

private enum CaptureMode: String { case detail, timeOnly = "time-only", skip }

// Match the shared contract's code-point limit and forbidden Unicode categories *before*
// taking any pixels. A truncated name could otherwise inherit a different app's policy.
func captureAppKey(_ name: String) -> String? {
    func validName(_ value: String) -> Bool {
        let scalars = value.unicodeScalars
        return !scalars.isEmpty && scalars.count <= 60 && scalars.allSatisfy { scalar in
            switch scalar.properties.generalCategory {
            case .control, .format, .surrogate, .privateUse, .unassigned, .lineSeparator, .paragraphSeparator: return false
            default: return true
            }
        }
    }
    guard validName(name) else { return nil }
    let key = name.precomposedStringWithCompatibilityMapping.trimmingCharacters(in:.whitespacesAndNewlines).lowercased(with:Locale(identifier:"und"))
    guard validName(key) else { return nil }
    return key == "wechat" || key == "weixin" ? "微信" : key
}

private func captureRules(_ raw: Any?) -> [String:CaptureMode]? {
    guard let rows = raw as? [[String:String]], rows.count <= 67 else { return nil }
    var rules: [String:CaptureMode] = [:]
    for row in rows {
        guard let app = row["app"], let key = captureAppKey(app),
              let mode = CaptureMode(rawValue:row["mode"] ?? "") else { return nil }
        rules[key] = mode
    }
    return rules
}

func opaquePageKey(salt: String, window: FrontWindow, title: String) -> String {
    let content = [salt, String(window.pid), String(window.window), title].joined(separator: "\u{0}")
    return SHA256.hash(data: Data(content.utf8)).map { String(format: "%02x", $0) }.joined()
}

func jpeg(_ image: CGImage) -> String? {
    guard image.width > 0, image.height > 0, max(image.width, image.height) <= 1440 else { return nil }
    for quality in [0.72, 0.50, 0.32] {
        let bytes = NSMutableData()
        guard let out = CGImageDestinationCreateWithData(bytes, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(out, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        if CGImageDestinationFinalize(out), bytes.length <= 1_048_576 {
            return "data:image/jpeg;base64," + (bytes as Data).base64EncodedString()
        }
    }
    return nil
}

/// Even a display-relative crop is filtered to a single window. The crop never asks for a full desktop image.
func captureContentWindow(_ window: SCWindow, display: SCDisplay? = nil, visible: CGRect? = nil) async throws -> CGImage? {
    let filter: SCContentFilter, frame: CGRect
    let config = SCStreamConfiguration()
    if let display, let visible {
        // Older macOS releases cannot exclude child windows from display-bound capture.
        guard #available(macOS 14.2, *), display.frame.contains(visible), window.frame.contains(visible) else { return nil }
        filter = SCContentFilter(display: display, including: [window])
        config.includeChildWindows = false
        config.sourceRect = visible.offsetBy(dx:-display.frame.minX,dy:-display.frame.minY)
        frame = visible
    } else {
        filter = SCContentFilter(desktopIndependentWindow: window)
        frame = filter.contentRect
        if #available(macOS 14.2, *) { config.includeChildWindows = false }
    }
    guard frame.width >= 64, frame.height >= 40 else { return nil }
    let scale = min(CGFloat(max(1,filter.pointPixelScale)), 1440 / max(frame.width,frame.height))
    config.width = max(1,Int(frame.width * scale)); config.height = max(1,Int(frame.height * scale))
    config.showsCursor = false; config.capturesAudio = false; config.ignoreShadowsSingleWindow = true
    return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
}

/// IPC has no network port. The caller owns an ephemeral mode-0700 directory and a mode-0600 socket.
final class SessionWire {
    private let fd: Int32
    private let writer = DispatchQueue(label: "app.focusdesk.capture.writer")
    let secret: String

    init?(socket path: String) {
        let folder = URL(fileURLWithPath: path).deletingLastPathComponent()
        guard folder.deletingLastPathComponent().path == "/tmp", folder.lastPathComponent.hasPrefix("focusdesk-cap-"),
              URL(fileURLWithPath: path).lastPathComponent == "session.sock" else { return nil }
        var metadata = stat()
        guard lstat(folder.path, &metadata) == 0, metadata.st_uid == getuid(), metadata.st_mode & S_IFMT == S_IFDIR,
              metadata.st_mode & 0o077 == 0, lstat(path, &metadata) == 0, metadata.st_uid == getuid(), metadata.st_mode & S_IFMT == S_IFSOCK,
              let token = try? String(contentsOf: folder.appendingPathComponent("secret"), encoding: .utf8), token.utf8.count == 64 else { return nil }
        secret = token
        let descriptor = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard descriptor >= 0 else { return nil }
        var address = sockaddr_un()
        address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size); address.sun_family = sa_family_t(AF_UNIX)
        let capacity = MemoryLayout.size(ofValue: address.sun_path)
        guard path.utf8.count < capacity else { Darwin.close(descriptor); return nil }
        withUnsafeMutableBytes(of: &address.sun_path) { raw in raw.copyBytes(from: path.utf8CString.map { UInt8(bitPattern: $0) }) }
        let connected = withUnsafePointer(to: &address) { ptr in ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            Darwin.connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
        } }
        var uid: uid_t = 0, gid: gid_t = 0
        guard connected == 0, getpeereid(descriptor, &uid, &gid) == 0, uid == getuid() else { Darwin.close(descriptor); return nil }
        var one: Int32 = 1, deadline = timeval(tv_sec: 2, tv_usec: 0)
        setsockopt(descriptor, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout.size(ofValue: one)))
        setsockopt(descriptor, SOL_SOCKET, SO_SNDTIMEO, &deadline, socklen_t(MemoryLayout.size(ofValue: deadline)))
        fd = descriptor
    }
    deinit { Darwin.close(fd) }

    func listen(_ receive: @escaping ([String: Any]?) -> Void) {
        DispatchQueue.global(qos: .utility).async { [self] in
            var pending = Data(), bytes = [UInt8](repeating: 0, count: 1024)
            while true {
                let count = Darwin.read(fd, &bytes, bytes.count)
                if count < 0 && errno == EINTR { continue }
                guard count > 0 else { break }
                pending.append(contentsOf: bytes.prefix(count))
                while let i = pending.firstIndex(of: 10) {
                    guard let command = (try? JSONSerialization.jsonObject(with: Data(pending[..<i]))) as? [String: Any] else {
                        DispatchQueue.main.async { receive(nil) }; return
                    }
                    pending.removeSubrange(...i)
                    DispatchQueue.main.async { receive(command) }
                }
                if pending.count > 32_768 { break }
            }
            DispatchQueue.main.async { receive(nil) }
        }
    }
    func send(_ message: [String: Any], completion: (() -> Void)? = nil) {
        writer.async { [self] in
            defer { if let completion { DispatchQueue.main.async(execute: completion) } }
            guard var data = try? JSONSerialization.data(withJSONObject: message) else { return }
            data.append(10)
            data.withUnsafeBytes { raw in
                guard let ptr = raw.baseAddress else { return }
                var sent = 0
                while sent < raw.count {
                    let n = Darwin.send(fd, ptr.advanced(by: sent), raw.count - sent, 0)
                    if n < 0 && errno == EINTR { continue }
                    guard n > 0 else { break }
                    sent += n
                }
            }
        }
    }
}

@MainActor
final class CaptureApplication: NSObject, NSApplicationDelegate, NSMenuDelegate {
    let wire: SessionWire
    let salt = UUID().uuidString
    var status: NSStatusItem?
    var active = false, closing = false, menuOpen = false, sleeping = false, locked = false
    var epoch = 0, captureID: Int?
    var captureTask: Task<Void, Never>?
    init(wire: SessionWire) { self.wire = wire }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let workspace = NSWorkspace.shared.notificationCenter
        workspace.addObserver(self, selector: #selector(changed), name: NSWorkspace.didActivateApplicationNotification, object: nil)
        workspace.addObserver(self, selector: #selector(changed), name: NSWorkspace.activeSpaceDidChangeNotification, object: nil)
        for name in [NSWorkspace.screensDidSleepNotification, NSWorkspace.sessionDidResignActiveNotification] {
            workspace.addObserver(self, selector: #selector(sleepNow), name: name, object: nil)
        }
        for name in [NSWorkspace.screensDidWakeNotification, NSWorkspace.sessionDidBecomeActiveNotification] {
            workspace.addObserver(self, selector: #selector(wakeNow), name: name, object: nil)
        }
        let center = DistributedNotificationCenter.default()
        center.addObserver(self, selector: #selector(lockNow), name: Notification.Name("com.apple.screenIsLocked"), object: nil)
        center.addObserver(self, selector: #selector(unlockNow), name: Notification.Name("com.apple.screenIsUnlocked"), object: nil)
        wire.listen { [weak self] command in self?.handle(command) }
        wire.send(["event":"hello", "secret":wire.secret])
    }
    @objc func changed() { epoch += 1 }
    @objc func sleepNow() { sleeping = true; changed() }
    @objc func wakeNow() { sleeping = false; changed() }
    @objc func lockNow() { locked = true; changed() }
    @objc func unlockNow() { locked = false; changed() }
    func menuWillOpen(_ menu: NSMenu) { menuOpen = true; changed() }
    func menuDidClose(_ menu: NSMenu) { menuOpen = false; changed() }

    func showStatus() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.title = "◉ FocusDesk · 等待授权"
        item.button?.toolTip = "FocusDesk 前台窗口记录"
        let menu = NSMenu(); menu.delegate = self
        let stop = menu.addItem(withTitle: "停止前台记录", action: #selector(userStop), keyEquivalent: "")
        stop.target = self; item.menu = menu; status = item
    }
    @objc func userStop() { finish("stopped", "USER_STOP", "你已从菜单栏停止前台记录。") }
    func finish(_ event: String, _ code: String, _ message: String) {
        guard !closing else { return }; closing = true; active = false; changed()
        captureTask?.cancel(); if let status { NSStatusBar.system.removeStatusItem(status) }
        wire.send(["event":event,"code":code,"message":message]) { NSApplication.shared.terminate(nil) }
    }
    func handle(_ command: [String: Any]?) {
        guard !closing else { return }
        guard let command, let op = command["op"] as? String else {
            closing = true; captureTask?.cancel(); NSApplication.shared.terminate(nil); return
        }
        switch op {
        case "preflight":
            guard status == nil else { return }
            let granted = CGPreflightScreenCaptureAccess()
            wire.send(["event":"permission", "granted":granted, "message":granted ? "录屏权限已授予。" : permissionMessage]) { NSApplication.shared.terminate(nil) }
        case "begin":
            guard status == nil else { return }; showStatus()
            // This path is reached only after the user starts a session and the Hub authenticates this app.
            guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else { finish("error","PERMISSION",permissionMessage); return }
            active = true; status?.button?.title = "◉ FocusDesk · 记录中"; wire.send(["event":"ready"])
        case "capture":
            guard let id = command["id"] as? Int, active else { return }
            guard captureID == nil, let rules = captureRules(command["rules"]) else {
                wire.send(["event":"frame","id":id,"frame":NSNull()]); return
            }
            captureID = id
            captureTask = Task { [weak self] in
                guard let self else { return }
                do {
                    let frame = try await self.capture(rules:rules)
                    if !Task.isCancelled, self.captureID == id, !self.closing {
                        self.wire.send(["event":"frame", "id":id, "frame":(frame as Any?) ?? NSNull()])
                    }
                } catch {
                    if !Task.isCancelled, !self.closing {
                        let failure = error as NSError
                        if !CGPreflightScreenCaptureAccess() || (failure.domain == SCStreamError.errorDomain && failure.code == SCStreamError.Code.userDeclined.rawValue) { self.finish("error","PERMISSION",permissionMessage) }
                        else { self.wire.send(["event":"frame","id":id,"frame":NSNull()]) }
                    }
                }
                if self.captureID == id { self.captureID = nil; self.captureTask = nil }
            }
        case "cancel": if command["id"] as? Int == captureID { captureTask?.cancel(); captureID = nil }
        case "stop": userStop()
        default: return
        }
    }
    func foreground() -> FrontWindow? {
        guard active, !closing, !sleeping, !locked, !menuOpen, !IsSecureEventInputEnabled(),
              CGDisplayIsAsleep(CGMainDisplayID()) == 0,
              let session = CGSessionCopyCurrentDictionary() as? [String:Any],
              session[kCGSessionOnConsoleKey as String] as? Bool == true,
              session[kCGSessionLoginDoneKey as String] as? Bool == true,
              session["CGSSessionScreenIsLocked"] as? Bool != true,
              let running = NSWorkspace.shared.frontmostApplication, running.isActive, !running.isHidden,
              let bundle = running.bundleIdentifier, let name = running.localizedName, !protectedApp(bundle,name),
              let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements], kCGNullWindowID) as? [[String:Any]] else { return nil }
        return selectWindow(pid: running.processIdentifier, name: name, bundle: bundle, windows: rows) {
            NSRunningApplication(processIdentifier:$0)?.bundleURL?.path == "/System/Library/CoreServices/Dock.app"
        }
    }
    private func capture(rules: [String:CaptureMode]) async throws -> [String:Any]? {
        guard CGPreflightScreenCaptureAccess() else { finish("error","PERMISSION",permissionMessage); return nil }
        let generation = epoch
        guard let first = foreground() else { return nil }
        let app = first.app
        let mode = rules[first.appKey] ?? .detail
        guard mode != .skip else { return nil }
        func stillCurrent() -> Bool { !Task.isCancelled && generation == epoch && foreground() == first }
        func appOnly(_ reason: String) -> [String:Any]? {
            stillCurrent() ? ["kind":"app-only", "app":app, "reason":reason] : nil
        }
        if mode == .timeOnly { return appOnly("policy") }
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        guard stillCurrent(), let window = content.windows.first(where: { $0.windowID == first.window &&
            $0.isOnScreen && $0.windowLayer == 0 && $0.owningApplication?.processID == first.pid }),
            first.rect == window.frame else { return nil }
        let scTitle = cleanTitle(window.title ?? "")
        guard !protectedTitle(scTitle), scTitle.isEmpty || first.title.isEmpty || scTitle == first.title else { return nil }
        let title = first.title.isEmpty ? scTitle : first.title
        var selected = visibleRegion(of:first, on:content.displays.map(\.frame))
        let checkDock = selected == nil && !first.dockSurfaces.isEmpty
        if checkDock {
            // Only reconsider the real Dock inside its display's usable work area. Verify
            // the actual hit window before and after sampling; any other owner vetoes the crop.
            selected = visibleRegion(of:first, on:content.displays.map(usableFrame), includeDock:false)
        }
        guard let region = selected else { return appOnly("obscured") }
        func ownsCrop() -> Bool { !checkDock || windowOwnsRegion(first.window,region.rect) }
        guard ownsCrop() else { return appOnly("obscured") }
        let partial = region.rect != first.rect
        let display = partial ? content.displays[region.displayIndex] : nil
        guard let image = try await captureContentWindow(window, display:display, visible:partial ? region.rect : nil) else { return appOnly("obscured") }
        if first.title.isEmpty && !scTitle.isEmpty {
            // Compare fresh metadata when Core Graphics omitted the browser tab title.
            let changed = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
            guard let after = changed.windows.first(where: { $0.windowID == first.window && $0.isOnScreen && $0.owningApplication?.processID == first.pid }),
                  cleanTitle(after.title ?? "") == scTitle else { return nil }
        }
        guard stillCurrent(), ownsCrop(), let encoded = jpeg(image), stillCurrent() else { return nil }
        var result: [String:Any] = ["image":encoded,"app":app,"pageKey":opaquePageKey(salt:salt,window:first,title:title)]
        if partial { result["partial"] = true }
        else if !title.isEmpty { result["pageTitle"] = String(title.unicodeScalars.prefix(160)) }
        return result
    }
}

#if !FOCUSDESK_CAPTURE_FIXTURES
@main struct FocusDeskCapture {
    @MainActor static func main() {
        let args = CommandLine.arguments
        guard args.count == 3, args[1] == "--session", let wire = SessionWire(socket:args[2]) else { return }
        let app = NSApplication.shared, delegate = CaptureApplication(wire:wire)
        app.setActivationPolicy(.accessory); app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
#endif
