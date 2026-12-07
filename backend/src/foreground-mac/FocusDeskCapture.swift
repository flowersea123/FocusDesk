import AppKit
import Carbon.HIToolbox
import CoreGraphics
import CryptoKit
import Darwin
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

private let permissionMessage = "请在「系统设置 → 隐私与安全性 → 屏幕与系统音频录制（或屏幕录制）」中允许 FocusDesk Screen Recorder，然后回到面板重新开始。"

struct WindowSurface: Equatable {
    let pid: pid_t
    let window: CGWindowID
    let rect: CGRect
    let layer: Int
    let sharing: Int
}

struct FrontWindow: Equatable {
    let pid: pid_t
    let window: CGWindowID
    let app: String
    let appKey: String
    let title: String
    let rect: CGRect
    let occluders: [CGRect]
    let dockSurfaces: [CGRect]
    var verificationSurfaces: [WindowSurface] = []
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
    return ["incognito", "inprivate", "private browsing", "无痕", "無痕", "隐私浏览", "私密瀏覽", "1password", "bitwarden", "keepass", "password manager", "钥匙串访问", "密码管理", "proton pass", "lastpass", "dashlane", "enpass"].contains(where: lower.contains)
}

/// WindowServer lists front to back. Never substitute a normal window behind another app.
func selectWindow(pid: pid_t, name: String, bundle: String, windows: [[String: Any]],
                  canVerifySurface: (pid_t, String) -> Bool = { _,_ in false },
                  isSystemDock: (pid_t) -> Bool = { _ in false }) -> FrontWindow? {
    guard let key = captureAppKey(name), !protectedApp(bundle, key) else { return nil }
    var occluders: [CGRect] = [], dockSurfaces: [CGRect] = []
    var verificationSurfaces: [WindowSurface] = []
    func isChromeBand(_ rect: CGRect, _ title: String) -> Bool {
        ["","chrome","google chrome"].contains(title.lowercased()) && rect.width >= 500 &&
            rect.height >= 40 && rect.height <= 160 && rect.width >= rect.height * 8
    }
    func corroboratesChromeBand(_ band: CGRect, after index: Int) -> Bool {
        var chrome = band, count = 1
        for row in windows.dropFirst(index + 1) {
            if (row[kCGWindowIsOnscreen as String] as? Bool) == false ||
                (row[kCGWindowAlpha as String] as? NSNumber)?.doubleValue == 0 { continue }
            guard let owner = row[kCGWindowOwnerPID as String] as? NSNumber,
                  let layer = row[kCGWindowLayer as String] as? NSNumber,
                  let bounds = row[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation:bounds), !rect.isInfinite else { return false }
            if rect.isEmpty { continue }
            let title = cleanTitle(row[kCGWindowName as String] as? String ?? "")
            if layer.intValue > 0 {
                if owner.int32Value == pid && protectedTitle(title) { return false }
                continue // The selector still collects every overlay as a hard exclusion.
            }
            guard layer.intValue == 0, owner.int32Value == pid,
                  row[kCGWindowNumber as String] is NSNumber,
                  let sharing = row[kCGWindowSharingState as String] as? NSNumber, sharing.intValue != 0,
                  !protectedTitle(title) else { return false }
            if rect.width < 64 || rect.height < 40 { continue }
            if isChromeBand(rect,title) {
                let combined = chrome.union(rect)
                guard count < 6, abs(rect.minX-band.minX) <= 2, abs(rect.maxX-band.maxX) <= 2,
                      rect.minY <= chrome.maxY+2, rect.maxY >= chrome.minY-2,
                      combined.height <= 160 else { return false }
                chrome = combined; count += 1
                continue
            }
            // Never search past another app, a private/unshareable window, or a
            // popup. A named body must align with this bounded contiguous stack.
            return rect.width >= 500 && rect.height >= 300 &&
                rect.minY >= chrome.minY-2 && rect.minY <= chrome.maxY+2 &&
                abs(rect.minX-band.minX) <= 2 && abs(rect.maxX-band.maxX) <= 2 &&
                !title.isEmpty && !["chrome","google chrome"].contains(title.lowercased())
        }
        return false
    }
    for (index,row) in windows.enumerated() {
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
            // This is only eligibility for an in-memory alpha/composition check.
            // It grants no visibility: all these rectangles remain exclusions below.
            if !protectedTitle(title), let number = row[kCGWindowNumber as String] as? NSNumber,
               let sharing = row[kCGWindowSharingState as String] as? NSNumber, sharing.intValue != 0,
               canVerifySurface(owner.int32Value,title) {
                verificationSurfaces.append(WindowSurface(pid:owner.int32Value,window:number.uint32Value,
                    rect:rect,layer:level.intValue,sharing:sharing.intValue))
                continue
            }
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
        // Chrome can expose its toolbar, tab row and unified chrome as normal
        // windows. Only a bounded same-width stack corroborated by its own named
        // content in this snapshot is auxiliary. Every strip stays an exclusion.
        if bundle == "com.google.Chrome", isChromeBand(rect,title), corroboratesChromeBand(rect,after:index) {
            occluders.append(rect)
            continue
        }
        return FrontWindow(pid: pid, window: number.uint32Value, app: name, appKey: key, title: title, rect: rect,
                           occluders: occluders.filter { $0.intersects(rect) },
                           dockSurfaces: dockSurfaces.filter { $0.intersects(rect) },
                           verificationSurfaces: verificationSurfaces.filter { $0.rect.intersects(rect) })
    }
    return nil
}

struct VisibleRegion: Equatable {
    let displayIndex: Int
    let rect: CGRect  // global WindowServer points, with a top-left origin
}

/// Title-free, window-relative geometry for a crop whose pixels were already approved.
func cropGeometry(window: CGRect, region: CGRect) -> [String:Double]? {
    let values = [window.minX,window.minY,window.width,window.height,region.minX,region.minY,region.width,region.height]
    guard values.allSatisfy({ $0.isFinite }), !region.isEmpty, !window.isEmpty,
          window.contains(region), region != window,
          window.width <= 100_000, window.height <= 100_000 else { return nil }
    return ["x":Double(region.minX-window.minX),"y":Double(region.minY-window.minY),
            "width":Double(region.width),"height":Double(region.height),
            "windowWidth":Double(window.width),"windowHeight":Double(window.height)]
}

/// Retry only smaller rectangles inside the already clear region. Other overlays
/// remain hard exclusions; hit testing never licenses ignoring their rectangles.
func dockFallbackRegions(_ region: VisibleRegion) -> [VisibleRegion] {
    let r = region.rect
    let pieces = [r,
        CGRect(x:r.minX,y:r.minY,width:r.width,height:r.height/2),
        CGRect(x:r.minX,y:r.midY,width:r.width,height:r.height/2),
        CGRect(x:r.minX,y:r.minY,width:r.width/2,height:r.height),
        CGRect(x:r.midX,y:r.minY,width:r.width/2,height:r.height)]
    return pieces.compactMap { piece in
        let rect = piece.inwardIntegral
        guard rect.width >= 128, rect.height >= 80 else { return nil }
        return VisibleRegion(displayIndex:region.displayIndex,rect:rect)
    }
}

/// Find a single clear rectangle. A floating toolbar must not split the clear body below it into columns.
func visibleRegions(of window: FrontWindow, on displays: [CGRect], includeDock: Bool = true,
                    includeVerification: Bool = true) -> [VisibleRegion] {
    let covers = window.occluders + (includeDock ? window.dockSurfaces : []) +
        (includeVerification ? window.verificationSurfaces.map(\.rect) : [])
    var regions: [VisibleRegion] = []
    func consider(_ piece: CGRect, display: Int) {
        let partial = piece != window.rect
        guard piece.width >= (partial ? 132 : 64), piece.height >= (partial ? 84 : 40) else { return }
        // Round inwards so logical-to-pixel scaling cannot include a neighbouring window.
        let rect = partial ? piece.insetBy(dx:2,dy:2).inwardIntegral : piece
        guard !partial || (rect.width >= 128 && rect.height >= 80) else { return }
        let region = VisibleRegion(displayIndex:display,rect:rect)
        if !regions.contains(region) { regions.append(region) }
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
    return regions.sorted {
        let a = $0.rect.width*$0.rect.height, b = $1.rect.width*$1.rect.height
        if a != b { return a > b }
        return abs($0.rect.midX-window.rect.midX)+abs($0.rect.midY-window.rect.midY) <
            abs($1.rect.midX-window.rect.midX)+abs($1.rect.midY-window.rect.midY)
    }
}

func visibleRegion(of window: FrontWindow, on displays: [CGRect], includeDock: Bool = true) -> VisibleRegion? {
    visibleRegions(of:window,on:displays,includeDock:includeDock).first
}

/// A contiguous rectangle whose every opaque pixel is identical in the target
/// before and after capture and in the actual display composition between them.
/// Nine hit points, alpha metadata and matching backgrounds cannot replace this test.
/// Rank only rectangles already admitted by visibility/pixel verification.
/// All inputs use one coordinate space; display-relative sizes alone cannot
/// identify the target window's reading area.
func prefersReadingRect(_ candidate: CGRect, over current: CGRect?, preferredArea: CGRect?) -> Bool {
    guard !candidate.isNull, !candidate.isEmpty else { return false }
    guard let current else { return true }
    let area = candidate.width*candidate.height, oldArea = current.width*current.height
    guard let body = preferredArea, !body.isNull, !body.isEmpty else { return area > oldArea }
    func isBody(_ rect: CGRect) -> Bool {
        let overlap = rect.intersection(body)
        let covered = overlap.isNull ? 0 : overlap.width*overlap.height
        return covered >= body.width*body.height*0.65 ||
            (body.contains(CGPoint(x:rect.midX,y:rect.midY)) && covered >= rect.width*rect.height*0.65)
    }
    let main = isBody(candidate), oldMain = isBody(current)
    if main != oldMain { return main && area >= oldArea*0.12 }
    return area > oldArea
}

func readingAreaPoints(window: CGRect) -> CGRect? {
    guard window.width >= 600, window.height >= 300 else { return nil }
    return CGRect(x:window.minX+window.width*0.30,y:window.minY+window.height*0.10,
                  width:window.width*0.66,height:window.height*0.72)
}

/// The same ranking is used after capture, not merely inside its histogram.
/// A smaller verified body may beat a clear sidebar on another display.
func preferredCaptureRegion(plain: VisibleRegion?, verified: [VisibleRegion], window: CGRect) -> VisibleRegion? {
    var selected = plain
    for region in verified where window.contains(region.rect) {
        if prefersReadingRect(region.rect,over:selected?.rect,preferredArea:readingAreaPoints(window:window)) { selected = region }
    }
    return selected
}

struct VerifiedPixelSelection {
    let largest: CGRect?
    let preferred: CGRect?
    let selected: CGRect?
    let mainCounts: [String:Int]
}

/// Preference changes only the ranking of rectangles proven safe by every
/// original pixel gate. It never re-admits an occluded or unmatched pixel.
func verifiedPixelSelection(before: [UInt8], composite: [UInt8], after: [UInt8],
                            width: Int, height: Int, minWidth: Int, minHeight: Int,
                            blocked: [UInt8]? = nil, preferredArea: CGRect? = nil, collectDiagnostics: Bool = false) -> VerifiedPixelSelection? {
    guard width > 0, height > 0, width <= 1440, height <= 1440,
          minWidth > 0, minHeight > 0, before.count == width * height * 4,
          composite.count == before.count, after.count == before.count,
          blocked == nil || blocked!.count == width*height else { return nil }
    let imageBounds = CGRect(x:0,y:0,width:width,height:height)
    let preference = preferredArea?.intersection(imageBounds).inwardIntegral
    let body = preference.flatMap { !$0.isNull && !$0.isEmpty ? $0 : nil }
    var heights = Array(repeating:0,count:width), best: CGRect?, bestArea = 0
    var preferred: CGRect?, preferredSize: CGFloat = 0
    var verifiedCount = 0, alphaBlocked = 0, fullyOpaque = 0, targetChanged = 0, compositionChanged = 0, nonopaque = 0
    let bx0 = body.map { Int($0.minX) } ?? 0, bx1 = body.map { Int($0.maxX) } ?? 0
    let by0 = body.map { Int($0.minY) } ?? 0, by1 = body.map { Int($0.maxY) } ?? 0
    func distance(_ r: CGRect) -> CGFloat {
        abs(r.midX-CGFloat(width)/2)/CGFloat(width) + abs(r.midY-CGFloat(height)/2)/CGFloat(height)
    }
    for y in 0..<height {
        for x in 0..<width {
            let i = (y * width + x) * 4
            let alpha = blocked?[y*width+x] ?? 0
            let opaque = before[i+3] == 255 && composite[i+3] == 255 && after[i+3] == 255
            let matches = alpha == 0 && opaque && (0..<4).allSatisfy {
                before[i+$0] == composite[i+$0] && before[i+$0] == after[i+$0]
            }
            if collectDiagnostics && x >= bx0 && x < bx1 && y >= by0 && y < by1 {
                if matches { verifiedCount += 1 }
                if alpha != 0 { alphaBlocked += 1 }
                if alpha == 255 { fullyOpaque += 1 }
                if !(0..<4).allSatisfy({ before[i+$0] == after[i+$0] }) { targetChanged += 1 }
                if !(0..<4).allSatisfy({ before[i+$0] == composite[i+$0] }) { compositionChanged += 1 }
                if !opaque { nonopaque += 1 }
            }
            heights[x] = matches ? heights[x]+1 : 0
        }
        var stack: [Int] = []
        for x in 0...width {
            let current = x == width ? 0 : heights[x]
            while let last = stack.last, heights[last] > current {
                let h = heights[stack.removeLast()], start = (stack.last ?? -1)+1, w = x-start
                guard w >= minWidth, h >= minHeight else { continue }
                let rect = CGRect(x:start,y:y-h+1,width:w,height:h)
                if w*h > bestArea || (w*h == bestArea && distance(rect) < best.map(distance) ?? .infinity) {
                    bestArea = w*h; best = rect
                }
                if let body {
                    let candidate = rect.intersection(body).inwardIntegral
                    let area = candidate.width*candidate.height
                    if candidate.width >= CGFloat(minWidth), candidate.height >= CGFloat(minHeight),
                       area > preferredSize || (area == preferredSize && distance(candidate) < preferred.map(distance) ?? .infinity) {
                        preferred = candidate; preferredSize = area
                    }
                }
            }
            if x < width { stack.append(x) }
        }
    }
    let selected = preferred.flatMap { prefersReadingRect($0,over:best,preferredArea:body) ? $0 : nil } ?? best
    let counts = collectDiagnostics ? ["verified":verifiedCount,"alphaBlocked":alphaBlocked,"fullyOpaqueOverlay":fullyOpaque,
        "targetChanged":targetChanged,"compositionChanged":compositionChanged,"nonopaqueTarget":nonopaque] : [:]
    return VerifiedPixelSelection(largest:best,preferred:preferred,selected:selected,mainCounts:counts)
}

func largestVerifiedPixelRect(before: [UInt8], composite: [UInt8], after: [UInt8],
                              width: Int, height: Int, minWidth: Int, minHeight: Int, blocked: [UInt8]? = nil,
                              preferredArea: CGRect? = nil) -> CGRect? {
    verifiedPixelSelection(before:before,composite:composite,after:after,width:width,height:height,
        minWidth:minWidth,minHeight:minHeight,blocked:blocked,preferredArea:preferredArea)?.selected
}

func preferredReadingArea(window: CGRect, region: CGRect, pixelWidth: Int, pixelHeight: Int) -> CGRect? {
    guard let reading = readingAreaPoints(window:window), region.width > 0, region.height > 0,
          pixelWidth > 0, pixelHeight > 0 else { return nil }
    let body = reading.intersection(region)
    guard !body.isNull, !body.isEmpty else { return nil }
    let sx = CGFloat(pixelWidth)/region.width, sy = CGFloat(pixelHeight)/region.height
    return CGRect(x:(body.minX-region.minX)*sx,y:(body.minY-region.minY)*sy,
                  width:body.width*sx,height:body.height*sy).inwardIntegral
}

func rgbaPixels(_ image: CGImage) -> [UInt8]? {
    guard image.width > 0, image.height > 0, image.width <= 1440, image.height <= 1440 else { return nil }
    var pixels = Array(repeating:UInt8(0),count:image.width*image.height*4)
    let ok = pixels.withUnsafeMutableBytes { bytes -> Bool in
        guard let context = CGContext(data:bytes.baseAddress,width:image.width,height:image.height,bitsPerComponent:8,
            bytesPerRow:image.width*4,space:CGColorSpaceCreateDeviceRGB(),
            bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue) else { return false }
        context.draw(image,in:CGRect(x:0,y:0,width:image.width,height:image.height)); return true
    }
    return ok ? pixels : nil
}

/// WindowServer hit testing is an ownership diagnostic, not proof of full-area visibility; it checks ownership without requesting Accessibility permission or generating input.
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

struct VerifiedCapture {
    let image: CGImage // target-window pixels only; never the display composition
    let region: VisibleRegion
}

/// The composed display is transient verification material. It is never encoded,
/// returned, written to disk, OCR'd or sent across IPC. Only an exactly matched
/// rectangle cut from the target window can leave this function.
private func captureDisplayComponents(_ windows: [SCWindow], display: SCDisplay, area: CGRect,
                                      width: Int, height: Int) async throws -> CGImage {
    let filter = SCContentFilter(display:display,including:windows)
    let config = SCStreamConfiguration()
    config.sourceRect = area.offsetBy(dx:-display.frame.minX,dy:-display.frame.minY)
    config.width = width; config.height = height
    config.showsCursor = false; config.capturesAudio = false
    config.shouldBeOpaque = false
    // ScreenCaptureKit defaults to a clear background; do not make surfaces opaque.
    if #available(macOS 14.2, *) { config.includeChildWindows = false }
    return try await SCScreenshotManager.captureImage(contentFilter:filter,configuration:config)
}

@MainActor func captureVerifiedRegion(_ window: SCWindow, display: SCDisplay, region: VisibleRegion,
                                     surfaces: [SCWindow], stillCurrent: () -> Bool,
    diagnostics: (([String:Any]) -> Void)? = nil) async throws -> VerifiedCapture? {
    guard #available(macOS 14.2, *), surfaces.count <= 4, stillCurrent(),
          let before = try await captureContentWindow(window,display:display,visible:region.rect), stillCurrent() else { return nil }
    // Only the explicit foreground and policy-eligible floating surface IDs
    // participate. Every other window rectangle was already a hard exclusion.
    var blocked = Array(repeating:UInt8(0),count:before.width*before.height)
    func alphaMask() async throws -> Bool {
        for surface in surfaces {
            guard stillCurrent() else { return false }
            let image = try await captureDisplayComponents([surface],display:display,area:region.rect,width:before.width,height:before.height)
            guard stillCurrent(), image.width == before.width, image.height == before.height,
                  let pixels = rgbaPixels(image) else { return false }
            for i in blocked.indices where pixels[i*4+3] != 0 {
                blocked[i] = diagnostics == nil ? 1 : max(blocked[i],pixels[i*4+3])
            }
        }
        return true
    }
    guard try await alphaMask(), stillCurrent() else { return nil }
    let composite = try await captureDisplayComponents([window]+surfaces,display:display,area:region.rect,width:before.width,height:before.height)
    guard stillCurrent(), try await alphaMask(),
          let after = try await captureContentWindow(window,display:display,visible:region.rect), stillCurrent(),
          composite.width == before.width, composite.height == before.height,
          after.width == before.width, after.height == before.height,
          let a = rgbaPixels(before), let b = rgbaPixels(composite), let c = rgbaPixels(after) else { return nil }
    let sx = CGFloat(before.width)/region.rect.width, sy = CGFloat(before.height)/region.rect.height
    let preferred = preferredReadingArea(window:window.frame,region:region.rect,pixelWidth:before.width,pixelHeight:before.height)
    let selection = verifiedPixelSelection(before:a,composite:b,after:c,width:before.width,height:before.height,
        minWidth:Int(ceil(132*sx)),minHeight:Int(ceil(84*sy)),blocked:blocked,preferredArea:preferred,collectDiagnostics:diagnostics != nil)
    func rectangle(_ value: CGRect?) -> Any {
        guard let value else { return NSNull() }
        return [Double(value.minX),Double(value.minY),Double(value.width),Double(value.height)]
    }
    diagnostics?(["stage":"verified-pixel-choice","pixelSize":[before.width,before.height],
        "preferredArea":rectangle(preferred),"largest":rectangle(selection?.largest),
        "preferred":rectangle(selection?.preferred),"selected":rectangle(selection?.selected),
        "mainCounts":selection?.mainCounts ?? [:],"surfaceCount":surfaces.count])
    guard let pixels = selection?.selected else { return nil }
    let pointRect = CGRect(x:region.rect.minX+pixels.minX/sx,y:region.rect.minY+pixels.minY/sy,
        width:pixels.width/sx,height:pixels.height/sy).insetBy(dx:2,dy:2).inwardIntegral
    guard pointRect.width >= 128, pointRect.height >= 80, region.rect.contains(pointRect), stillCurrent() else { return nil }
    let minX = ceil((pointRect.minX-region.rect.minX)*sx), minY = ceil((pointRect.minY-region.rect.minY)*sy)
    let maxX = floor((pointRect.maxX-region.rect.minX)*sx), maxY = floor((pointRect.maxY-region.rect.minY)*sy)
    let crop = CGRect(x:minX,y:minY,width:maxX-minX,height:maxY-minY)
    guard pixels.contains(crop), let image = before.cropping(to:crop), stillCurrent() else { return nil }
    return VerifiedCapture(image:image,region:VisibleRegion(displayIndex:region.displayIndex,rect:pointRect))
}

// A desktop frame is a separate, unattributed source. Its consumer must apply
// OCR-only input/privacy/prose checks and may never inherit the app's task.
struct DesktopAuditLayer: Equatable {
    enum Policy { case permitted, transparentSystem, forbidden }
    let window: CGWindowID
    let pid: pid_t
    let rect: CGRect
    let layer: Int
    let sharing: Int
    let alpha: Double
    let caption: String
    let policy: Policy
    let target: Bool
}

/// Inspect only potentially contributing pixels from top to bottom. Alpha==1
/// metadata and a window's rectangle do not establish opaque coverage.
struct DesktopCoverageAudit {
    let width: Int
    let height: Int
    private(set) var covered: [UInt8]
    private(set) var complete = false
    private(set) var rejected = false
    init?(width: Int, height: Int) {
        guard width > 0, height > 0, width <= 1440, height <= 1440 else { return nil }
        self.width=width; self.height=height; covered=Array(repeating:0,count:width*height)
    }
    mutating func inspect(rect: CGRect, policy: DesktopAuditLayer.Policy, alpha: [UInt8]?, globalAlpha: Double, target: Bool) -> Bool {
        guard !rejected, !complete, globalAlpha.isFinite, globalAlpha > 0, globalAlpha <= 1,
              [rect.minX,rect.minY,rect.width,rect.height].allSatisfy({ $0.isFinite }) else { rejected=true; return false }
        let bounds=rect.intersection(CGRect(x:0,y:0,width:width,height:height))
        guard !bounds.isNull, !bounds.isEmpty else { return true }
        let x0=max(0,Int(floor(bounds.minX))), x1=min(width,Int(ceil(bounds.maxX)))
        let y0=max(0,Int(floor(bounds.minY))), y1=min(height,Int(ceil(bounds.maxY)))
        var contribution=false
        for y in y0..<y1 { for x in x0..<x1 where covered[y*width+x] == 0 { contribution=true } }
        if contribution {
            guard policy != .forbidden, let alpha, alpha.count == width*height else { rejected=true; return false }
            for y in y0..<y1 { for x in x0..<x1 where covered[y*width+x] == 0 {
                let i=y*width+x
                if policy == .transparentSystem && alpha[i] != 0 { rejected=true; return false }
                if policy == .permitted && globalAlpha == 1 && alpha[i] == 255 { covered[i]=1 }
            } }
        }
        complete=covered.allSatisfy { $0 == 1 }
        // Never descend behind the foreground target to obtain an opacity mask.
        if target && !complete { rejected=true; return false }
        return true
    }
}

func desktopMaterialRegion(window: CGRect, displays: [CGRect]) -> VisibleRegion? {
    guard let body=readingAreaPoints(window:window) else { return nil }
    let width=min(960,body.width), height=min(560,body.height)
    let main=CGRect(x:body.midX-width/2,y:body.midY-height/2,width:width,height:height)
    return displays.enumerated().compactMap { index,display -> VisibleRegion? in
        let region=main.intersection(display).intersection(window).insetBy(dx:2,dy:2).inwardIntegral
        guard !region.isNull, region.width >= 320, region.height >= 200, region != window else { return nil }
        return VisibleRegion(displayIndex:index,rect:region)
    }.max { $0.rect.width*$0.rect.height < $1.rect.width*$1.rect.height }
}

func qualifiedReadingRegion(_ region: VisibleRegion?, window: CGRect) -> Bool {
    guard let rect=region?.rect, let body=readingAreaPoints(window:window),
          rect.width >= min(360,window.width*0.25), rect.height >= min(220,window.height*0.25) else { return false }
    let overlap=rect.intersection(body)
    return !overlap.isNull && (overlap.width*overlap.height >= body.width*body.height*0.65 ||
        (body.contains(CGPoint(x:rect.midX,y:rect.midY)) && overlap.width*overlap.height >= rect.width*rect.height*0.65))
}

@MainActor private func desktopStack(target: FrontWindow, area: CGRect, content: SCShareableContent,
                                    rules: [String:CaptureMode]) -> [DesktopAuditLayer]? {
    guard let rows=CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]] else { return nil }
    var result:[DesktopAuditLayer]=[]
    for row in rows {
        if row[kCGWindowIsOnscreen as String] as? Bool == false { continue }
        guard let opacity=row[kCGWindowAlpha as String] as? NSNumber,
              let owner=row[kCGWindowOwnerPID as String] as? NSNumber,
              let number=row[kCGWindowNumber as String] as? NSNumber,
              let level=row[kCGWindowLayer as String] as? NSNumber,
              let raw=row[kCGWindowBounds as String] as? NSDictionary,
              let rect=CGRect(dictionaryRepresentation:raw), !rect.isInfinite,
              [rect.minX,rect.minY,rect.width,rect.height].allSatisfy({ $0.isFinite }) else { return nil }
        if opacity.doubleValue == 0 || rect.isEmpty || !rect.intersects(area) { continue }
        guard opacity.doubleValue.isFinite, opacity.doubleValue > 0, opacity.doubleValue <= 1 else { return nil }
        let sharing=(row[kCGWindowSharingState as String] as? NSNumber)?.intValue ?? 0
        let cg=cleanTitle(row[kCGWindowName as String] as? String ?? "")
        let sc=content.windows.first { $0.windowID == number.uint32Value && $0.isOnScreen &&
            $0.owningApplication?.processID == owner.int32Value && $0.windowLayer == level.intValue && $0.frame == rect }
        let caption=cleanTitle(sc?.title ?? "")
        let isTarget=number.uint32Value == target.window && owner.int32Value == target.pid
        var policy=DesktopAuditLayer.Policy.forbidden
        if sharing != 0, sc != nil, !protectedTitle(cg), !protectedTitle(caption),
           cg.isEmpty || caption.isEmpty || cg == caption,
           let app=NSRunningApplication(processIdentifier:owner.int32Value), !app.isTerminated, !app.isHidden,
           let bundle=app.bundleIdentifier, let name=app.localizedName, let key=captureAppKey(name),
           !protectedApp(bundle,name), (rules[key] ?? .detail) == .detail {
            let isDock=bundle == "com.apple.dock" && app.bundleURL?.path == "/System/Library/CoreServices/Dock.app"
            if isDock { policy = .transparentSystem }
            else if !bundle.hasPrefix("com.apple."), app.bundleURL != nil, !cg.isEmpty || !caption.isEmpty {
                // A named ordinary detail window is eligible, never an attested
                // author or task. Node still rejects its input/private/UI rows.
                let title=cg.isEmpty ? caption : cg
                if title.range(of:#"(?:\b(?:log[ -]?in|sign[ -]?in|password|passcode|credential|recovery|verification|draft|compose|message input)\b|登录|登入|密码|验证码|恢复码|草稿|输入消息)"#,
                    options:.regularExpression.union(.caseInsensitive)) == nil { policy = .permitted }
            }
        }
        result.append(DesktopAuditLayer(window:number.uint32Value,pid:owner.int32Value,rect:rect,layer:level.intValue,
            sharing:sharing,alpha:opacity.doubleValue,caption:cg+"\u{0}"+caption,policy:policy,target:isTarget))
        if isTarget { return result }
        if result.count > 8 { return nil }
    }
    return nil
}

@MainActor private func captureVisibleDesktop(target: FrontWindow, content: SCShareableContent,
    rules: [String:CaptureMode], baseKey: String, stillCurrent: () -> Bool,
    diagnostics: (([String:Any]) -> Void)?) async throws -> [String:Any]? {
    guard #available(macOS 14.2, *), stillCurrent(),
          let region=desktopMaterialRegion(window:target.rect,displays:content.displays.map(\.frame)),
          content.displays.indices.contains(region.displayIndex),
          let original=desktopStack(target:target,area:region.rect,content:content,rules:rules) else { return nil }
    let display=content.displays[region.displayIndex],scale=min(2,1440/max(region.rect.width,region.rect.height))
    let width=max(1,Int(floor(region.rect.width*scale))),height=max(1,Int(floor(region.rect.height*scale)))
    let sx=CGFloat(width)/region.rect.width,sy=CGFloat(height)/region.rect.height
    func physical() async throws -> CGImage {
        let filter=SCContentFilter(display:display,excludingWindows:[])
        let config=SCStreamConfiguration()
        config.sourceRect=region.rect.offsetBy(dx:-display.frame.minX,dy:-display.frame.minY)
        config.width=width;config.height=height;config.showsCursor=true;config.capturesAudio=false
        config.shouldBeOpaque=false;config.includeChildWindows=true
        return try await SCScreenshotManager.captureImage(contentFilter:filter,configuration:config)
    }
    func audit() async throws -> [SCWindow]? {
        guard var state=DesktopCoverageAudit(width:width,height:height) else { return nil }
        var accepted:[SCWindow]=[]
        for layer in original {
            guard stillCurrent() else { return nil }
            let rect=CGRect(x:(layer.rect.minX-region.rect.minX)*sx,y:(layer.rect.minY-region.rect.minY)*sy,
                            width:layer.rect.width*sx,height:layer.rect.height*sy)
            if layer.policy == .forbidden {
                guard state.inspect(rect:rect,policy:.forbidden,alpha:nil,globalAlpha:layer.alpha,target:layer.target) else {
                    diagnostics?(["stage":"visible-desktop-abstain","reason":"forbidden-or-unknown-contributor","window":Int(layer.window),"layer":layer.layer]); return nil
                }
                continue
            }
            guard let window=content.windows.first(where:{ $0.windowID == layer.window && $0.owningApplication?.processID == layer.pid }),
                  let pixels=rgbaPixels(try await captureDisplayComponents([window],display:display,area:region.rect,width:width,height:height)) else { return nil }
            let alpha=stride(from:3,to:pixels.count,by:4).map { pixels[$0] }
            guard state.inspect(rect:rect,policy:layer.policy,alpha:alpha,globalAlpha:layer.alpha,target:layer.target) else {
                diagnostics?(["stage":"visible-desktop-abstain","reason":layer.target ? "foreground-not-opaque" : "unverified-surface-opacity","window":Int(layer.window),"layer":layer.layer]); return nil
            }
            if layer.policy == .permitted { accepted.append(window) }
            if state.complete { return accepted }
        }
        return nil
    }
    guard stillCurrent(), let permitted=try await audit(), !permitted.isEmpty else {
        diagnostics?(["stage":"visible-desktop-abstain","reason":"stack-opacity-or-policy"]); return nil
    }
    let before=try await physical()
    // This allowed-only rendering is transient verification, never the output.
    // No forbidden window is removed from the actual desktop frame returned.
    let allowed=try await captureDisplayComponents(permitted,display:display,area:region.rect,width:width,height:height)
    guard stillCurrent(), let permittedAfter=try await audit(), permittedAfter.map(\.windowID) == permitted.map(\.windowID) else { return nil }
    let after=try await physical()
    guard stillCurrent(), let refreshed=try? await SCShareableContent.excludingDesktopWindows(true,onScreenWindowsOnly:true),
          let current=desktopStack(target:target,area:region.rect,content:refreshed,rules:rules),current == original,
          before.width == width,before.height == height,after.width == width,after.height == height,
          let a=rgbaPixels(before),let b=rgbaPixels(allowed),let c=rgbaPixels(after),
          a.count == b.count,a.count == c.count else { return nil }
    guard a == b,a == c,stride(from:3,to:b.count,by:4).allSatisfy({ b[$0] == 255 }) else {
        if diagnostics != nil {
            var changed=0,unmatched=0
            for i in stride(from:0,to:a.count,by:4) {
                if !(0..<4).allSatisfy({ a[i+$0] == c[i+$0] }) { changed += 1 }
                if !(0..<4).allSatisfy({ a[i+$0] == b[i+$0] }) { unmatched += 1 }
            }
            diagnostics?(["stage":"visible-desktop-abstain","reason":"physical-changed-or-unmatched","changedPixels":changed,"unmatchedPixels":unmatched])
        }
        return nil
    }
    guard let crop=cropGeometry(window:target.rect,region:region.rect),let encoded=jpeg(before),stillCurrent() else { return nil }
    let scope=baseKey+":visible-desktop:"+[region.rect.minX,region.rect.minY,region.rect.width,region.rect.height].map(String.init(describing:)).joined(separator:",")+":"+permitted.map { String($0.windowID) }.joined(separator:",")
    let pageKey=SHA256.hash(data:Data(scope.utf8)).map { String(format:"%02x",$0) }.joined()
    diagnostics?(["stage":"visible-desktop-approved","region":[Double(region.rect.minX-target.rect.minX),Double(region.rect.minY-target.rect.minY),Double(region.rect.width),Double(region.rect.height)],"contributorCount":permitted.count])
    return ["app":target.app,"image":encoded,"sourceScope":"visible-desktop","partial":true,"crop":crop,"pageKey":pageKey]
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
                    let diagnostic: (([String:Any]) -> Void)? = command["diagnostics"] as? Bool == true ? { fields in
                        self.wire.send(["event":"capture-diagnostic","id":id,"diagnostic":fields])
                    } : nil
                    let frame = try await self.capture(rules:rules,diagnostics:diagnostic,allowVisibleDesktop:command["allowVisibleDesktop"] as? Bool == true)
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
    private func foreground(rules: [String:CaptureMode] = [:]) -> FrontWindow? {
        guard active, !closing, !sleeping, !locked, !menuOpen, !IsSecureEventInputEnabled(),
              CGDisplayIsAsleep(CGMainDisplayID()) == 0,
              let session = CGSessionCopyCurrentDictionary() as? [String:Any],
              session[kCGSessionOnConsoleKey as String] as? Bool == true,
              session[kCGSessionLoginDoneKey as String] as? Bool == true,
              session["CGSSessionScreenIsLocked"] as? Bool != true,
              let running = NSWorkspace.shared.frontmostApplication, running.isActive, !running.isHidden,
              let bundle = running.bundleIdentifier, let name = running.localizedName, !protectedApp(bundle,name),
              let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements], kCGNullWindowID) as? [[String:Any]] else { return nil }
        return selectWindow(pid: running.processIdentifier, name: name, bundle: bundle, windows: rows,
            canVerifySurface: { owner,title in
                guard let process = NSRunningApplication(processIdentifier:owner), let id = process.bundleIdentifier,
                      let label = process.localizedName, let key = captureAppKey(label),
                      !protectedApp(id,label), !protectedTitle(title) else { return false }
                return (rules[key] ?? .detail) == .detail
            }, isSystemDock: {
                NSRunningApplication(processIdentifier:$0)?.bundleURL?.path == "/System/Library/CoreServices/Dock.app"
            })
    }
    private func capture(rules: [String:CaptureMode], diagnostics: (([String:Any]) -> Void)? = nil, allowVisibleDesktop: Bool = false) async throws -> [String:Any]? {
        guard CGPreflightScreenCaptureAccess() else { finish("error","PERMISSION",permissionMessage); return nil }
        let generation = epoch
        guard let first = foreground(rules:rules) else { return nil }
        let app = first.app
        let mode = rules[first.appKey] ?? .detail
        guard mode != .skip else { return nil }
        func stillCurrent() -> Bool { !Task.isCancelled && generation == epoch && foreground(rules:rules) == first }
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
        let displays = content.displays.map(\.frame)
        let plain = visibleRegion(of:first,on:displays)
        diagnostics?(["stage":"window-selection","targetSize":[Double(first.rect.width),Double(first.rect.height)],
            "hardOccluderCount":first.occluders.count,"verificationSurfaceCount":first.verificationSurfaces.count,
            "verificationSurfaces":first.verificationSurfaces.map { ["window":Int($0.window),"layer":$0.layer,
                "rect":[Double($0.rect.minX-first.rect.minX),Double($0.rect.minY-first.rect.minY),Double($0.rect.width),Double($0.rect.height)]] }])
        var approved: VerifiedCapture?
        if !first.verificationSurfaces.isEmpty, first.verificationSurfaces.count <= 4 {
            let surfaces = first.verificationSurfaces.compactMap { surface in content.windows.first {
                $0.windowID == surface.window && $0.owningApplication?.processID == surface.pid &&
                $0.windowLayer == surface.layer && $0.frame == surface.rect && $0.isOnScreen &&
                !protectedTitle($0.title ?? "")
            }}
            if surfaces.count == first.verificationSurfaces.count {
                // Reconsider larger bodies even when a conservative edge rectangle
                // exists. A failed exact comparison never weakens the plain crop.
                for candidate in visibleRegions(of:first,on:displays,includeVerification:false).prefix(3) {
                    guard stillCurrent() else { return nil }
                    if let verified = try? await captureVerifiedRegion(window,display:content.displays[candidate.displayIndex],
                        region:candidate,surfaces:surfaces,stillCurrent:stillCurrent,diagnostics:diagnostics),
                        preferredCaptureRegion(plain:approved?.region ?? plain,verified:[verified.region],window:first.rect) == verified.region {
                        approved = verified
                        if let body = readingAreaPoints(window:first.rect), verified.region.rect.contains(body) { break }
                    }
                }
            }
        }
        if allowVisibleDesktop && !qualifiedReadingRegion(approved?.region ?? plain,window:first.rect), stillCurrent(),
           let desktop = try? await captureVisibleDesktop(target:first,content:content,rules:rules,
               baseKey:opaquePageKey(salt:salt,window:first,title:title),stillCurrent:stillCurrent,diagnostics:diagnostics) { return desktop }
        guard let region = approved?.region ?? plain else { return appOnly("obscured") }
        let partial = region.rect != first.rect
        let display = partial ? content.displays[region.displayIndex] : nil
        let source: CGImage?
        if let approved { source = approved.image }
        else { source = try await captureContentWindow(window,display:display,visible:partial ? region.rect : nil) }
        guard let image = source else { return appOnly("obscured") }
        if first.title.isEmpty && !scTitle.isEmpty {
            // Compare fresh metadata when Core Graphics omitted the browser tab title.
            let changed = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
            guard let after = changed.windows.first(where: { $0.windowID == first.window && $0.isOnScreen && $0.owningApplication?.processID == first.pid }),
                  cleanTitle(after.title ?? "") == scTitle else { return nil }
        }
        guard stillCurrent(), let encoded = jpeg(image), stillCurrent() else { return nil }
        var result: [String:Any] = ["image":encoded,"app":app,"pageKey":opaquePageKey(salt:salt,window:first,title:title)]
        if partial {
            guard let crop = cropGeometry(window:first.rect,region:region.rect) else { return appOnly("obscured") }
            result["partial"] = true
            result["crop"] = crop
        }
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
