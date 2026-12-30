// Native macOS automation, input injection, ScreenCaptureKit frame capture, and pixel
// audit driver for the Sigo NSH Desktop performance gate suite (ADR-0087, SIGO-1058).
// Compiled and cached on demand by `lib/native-driver.ts`.
import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

func usage() -> Never {
    fputs("""
    Usage:
      desktop-driver activate <pid>
      desktop-driver winlist [pid]
      desktop-driver move-resize <pid> <x> <y> <w> <h>
      desktop-driver click <x> <y>
      desktop-driver key <keycode> [modifiers-csv]
      desktop-driver guarded-key <pid> <keycode> [modifiers-csv]
      desktop-driver idle
      desktop-driver input-source
      desktop-driver secure-input
      desktop-driver display-cadence [display-id]
      desktop-driver displays
      desktop-driver resize-sweep <pid> <x> <y> <w0> <h0> <w1> <h1 > <steps> <interval-ms>
      desktop-driver drag-divider <x0> <y0> <x1> <y1> <steps> <interval-ms> [--one-way]
      desktop-driver inertial-scroll <x> <y> <v0-pt-per-frame> <decay> <frames> <interval-ms>
      desktop-driver capture-frames <pid> <duration-ms> <fps> <outdir> [--display] [--timestamps-only]
      desktop-driver click-to-pixel <pid> <rounds> <roi-x,y,w,h> <element-id-a> <element-id-b>
      desktop-driver watch-marker
      desktop-driver audit-resize <frames-dir> [--out report.json]
      desktop-driver audit-tear <frames-dir> [--out report.json]
    """, stderr)
    exit(2)
}

func writeJson(_ dict: [String: Any], outPath: String? = nil) {
    guard let data = try? JSONSerialization.data(withJSONObject: dict, options: [.prettyPrinted, .sortedKeys]),
          let text = String(data: data, encoding: .utf8)
    else { return }
    if let path = outPath {
        try? (text + "\n").write(toFile: path, atomically: true, encoding: .utf8)
    }
    print(text)
}

func outFlagPath(_ args: [String]) -> String? {
    guard let idx = args.firstIndex(of: "--out"), idx + 1 < args.count else { return nil }
    return args[idx + 1]
}

@MainActor
func cmdActivate(_ args: [String]) {
    guard args.count >= 1, let pid = pid_t(args[0]) else { usage() }
    guard let app = NSRunningApplication(processIdentifier: pid) else {
        fputs("activate: no running app for pid \(pid)\n", stderr)
        exit(1)
    }
    // A background command-line process cannot reliably activate another app on macOS 14.
    // Cooperatively transfer activation from the driver, then verify the actual frontmost PID.
    if #available(macOS 14.0, *), !app.isActive {
        let driver = NSApplication.shared
        driver.setActivationPolicy(.accessory)
        driver.activate()
        let deadline = Date().addingTimeInterval(1)
        while !driver.isActive && Date() < deadline {
            RunLoop.main.run(until: Date().addingTimeInterval(0.02))
        }
        driver.yieldActivation(to: app)
    }
    _ = app.activate(options: [.activateAllWindows])
    let deadline = Date().addingTimeInterval(2)
    while NSWorkspace.shared.frontmostApplication?.processIdentifier != pid {
        guard Date() < deadline else {
            fputs("activate: keep the benchmark window in front and retry\n", stderr)
            exit(1)
        }
        RunLoop.main.run(until: Date().addingTimeInterval(0.02))
    }
    print("activate pid=\(pid) ok=true")
}

func cmdWinlist(_ args: [String]) {
    let filterPid: pid_t? = args.first.flatMap { pid_t($0) }
    let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] else {
        return
    }
    for info in list {
        guard let pid = info[kCGWindowOwnerPID as String] as? pid_t else { continue }
        if let f = filterPid, pid != f { continue }
        let layer = info[kCGWindowLayer as String] as? Int ?? 0
        if layer != 0 { continue }
        let wid = info[kCGWindowNumber as String] as? Int ?? 0
        let name = info[kCGWindowName as String] as? String ?? ""
        let b = info[kCGWindowBounds as String] as? [String: Any] ?? [:]
        let x = Int((b["X"] as? Double) ?? 0)
        let y = Int((b["Y"] as? Double) ?? 0)
        let w = Int((b["Width"] as? Double) ?? 0)
        let h = Int((b["Height"] as? Double) ?? 0)
        if w < 50 || h < 50 { continue }
        print("\(wid)\t\(pid)\t\(x),\(y),\(w),\(h)\t\(name)")
    }
}

func firstAxWindow(pid: pid_t, waitMs: Int = 5_000) -> AXUIElement? {
    let app = AXUIElementCreateApplication(pid)
    let attempts = max(1, waitMs / 100)
    for _ in 0..<attempts {
        var val: AnyObject?
        let rc = AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &val)
        if rc == .success, let wins = val as? [AXUIElement], let first = wins.first {
            return first
        }
        usleep(100_000)
    }
    return nil
}

func setAxFrame(_ win: AXUIElement, x: Double, y: Double, w: Double, h: Double) {
    var pos = CGPoint(x: x, y: y)
    var size = CGSize(width: w, height: h)
    if let pVal = AXValueCreate(.cgPoint, &pos) {
        AXUIElementSetAttributeValue(win, kAXPositionAttribute as CFString, pVal)
    }
    if let sVal = AXValueCreate(.cgSize, &size) {
        AXUIElementSetAttributeValue(win, kAXSizeAttribute as CFString, sVal)
    }
}

func cmdMoveResize(_ args: [String]) {
    guard args.count >= 5,
          let pid = pid_t(args[0]),
          let x = Double(args[1]),
          let y = Double(args[2]),
          let w = Double(args[3]),
          let h = Double(args[4])
    else { usage() }
    guard let win = firstAxWindow(pid: pid) else {
        fputs("move-resize: could not find AXWindow for pid \(pid)\n", stderr)
        exit(1)
    }
    setAxFrame(win, x: x, y: y, w: w, h: h)
    usleep(120_000)
    // Apply twice so macOS cross-display moves also settle size cleanly.
    setAxFrame(win, x: x, y: y, w: w, h: h)
    print("move-resize pid=\(pid) x=\(Int(x)) y=\(Int(y)) w=\(Int(w)) h=\(Int(h))")
}

func cmdClick(_ args: [String]) {
    guard args.count >= 2, let x = Double(args[0]), let y = Double(args[1]) else { usage() }
    let src = CGEventSource(stateID: .hidSystemState)
    let p = CGPoint(x: x, y: y)
    CGWarpMouseCursorPosition(p)
    CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left)?
        .post(tap: .cghidEventTap)
    usleep(20_000)
    if let down = CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: p, mouseButton: .left) {
        down.setIntegerValueField(.mouseEventClickState, value: 1)
        down.post(tap: .cghidEventTap)
    }
    usleep(20_000)
    if let up = CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left) {
        up.setIntegerValueField(.mouseEventClickState, value: 1)
        up.post(tap: .cghidEventTap)
    }
    print("click x=\(Int(x)) y=\(Int(y))")
}

func cmdKey(_ args: [String], target: pid_t? = nil) {
    if let target {
        guard CGPreflightPostEventAccess(),
              NSWorkspace.shared.frontmostApplication?.processIdentifier == target
        else {
            fputs("guarded-key: target must be frontmost and keyboard posting authorized\n", stderr)
            exit(1)
        }
    }
    guard args.count >= 1, let code = UInt16(args[0]) else { usage() }
    var flags = CGEventFlags()
    if args.count >= 2 {
        for raw in args[1].split(separator: ",") {
            switch raw.lowercased() {
            case "cmd", "command": flags.insert(.maskCommand)
            case "ctrl", "control": flags.insert(.maskControl)
            case "shift": flags.insert(.maskShift)
            case "alt", "option": flags.insert(.maskAlternate)
            default: break
            }
        }
    }
    let src = CGEventSource(stateID: .hidSystemState)
    if let down = CGEvent(keyboardEventSource: src, virtualKey: CGKeyCode(code), keyDown: true) {
        down.flags = flags
        let keyTime = CMClockGetTime(CMClockGetHostTimeClock()).seconds
        down.post(tap: .cghidEventTap)
        if target != nil { print("keydown_host=\(keyTime)") }
    }
    usleep(25_000)
    if let up = CGEvent(keyboardEventSource: src, virtualKey: CGKeyCode(code), keyDown: false) {
        up.flags = flags
        up.post(tap: .cghidEventTap)
    }
    print("key code=\(code)")
}

func describeDisplay(_ display: CGDirectDisplayID) -> [String: Any] {
    let bounds = CGDisplayBounds(display)
    return [
        "display": display, "x": bounds.minX, "y": bounds.minY,
        "width": bounds.width, "height": bounds.height,
        "mode_hz": CGDisplayCopyDisplayMode(display)?.refreshRate ?? 0,
    ]
}

func cmdDisplays() {
    var count: UInt32 = 0
    guard CGGetActiveDisplayList(0, nil, &count) == .success else { exit(1) }
    var displays = [CGDirectDisplayID](repeating: 0, count: Int(count))
    guard CGGetActiveDisplayList(count, &displays, &count) == .success else { exit(1) }
    writeJson(["displays": displays.prefix(Int(count)).map(describeDisplay)])
}

func cmdDisplayCadence(_ args: [String]) {
    let display = args.first.flatMap(CGDirectDisplayID.init) ?? CGMainDisplayID()
    var link: CVDisplayLink?
    guard CVDisplayLinkCreateWithCGDisplay(display, &link) == kCVReturnSuccess, let link else {
        fputs("display-cadence: no display link for the main display\n", stderr)
        exit(1)
    }
    let nominal = CVDisplayLinkGetNominalOutputVideoRefreshPeriod(link)
    let nominalSeconds = Double(nominal.timeValue) / Double(nominal.timeScale)
    CVDisplayLinkSetOutputHandler(link) { _, _, _, _, _ in kCVReturnSuccess }
    guard CVDisplayLinkStart(link) == kCVReturnSuccess else { exit(1) }
    Thread.sleep(forTimeInterval: 0.55)
    let actual = CVDisplayLinkGetActualOutputVideoRefreshPeriod(link)
    CVDisplayLinkStop(link)
    guard actual.isFinite, actual > 0 else {
        fputs("display-cadence: display refresh could not be measured\n", stderr)
        exit(1)
    }
    var report = describeDisplay(display)
    report["nominal_ms"] = nominalSeconds * 1000
    report["actual_ms"] = actual * 1000
    writeJson(report)
}

func cmdResizeSweep(_ args: [String]) {
    guard args.count >= 9,
          let pid = pid_t(args[0]),
          let x = Double(args[1]),
          let y = Double(args[2]),
          let w0 = Double(args[3]),
          let h0 = Double(args[4]),
          let w1 = Double(args[5]),
          let h1 = Double(args[6]),
          let steps = Int(args[7]),
          let intervalMs = Double(args[8]),
          steps >= 2
    else { usage() }

    guard let win = firstAxWindow(pid: pid) else {
        fputs("resize-sweep: could not find AXWindow for pid \(pid)\n", stderr)
        exit(1)
    }
    let sleepUs = UInt32(max(intervalMs * 1000.0, 1000.0))
    for i in 0...steps {
        let t = Double(i) / Double(steps)
        let w = (w0 + (w1 - w0) * t).rounded()
        let h = (h0 + (h1 - h0) * t).rounded()
        setAxFrame(win, x: x, y: y, w: w, h: h)
        usleep(sleepUs)
    }
    for i in 0...steps {
        let t = Double(i) / Double(steps)
        let w = (w1 + (w0 - w1) * t).rounded()
        let h = (h1 + (h0 - h1) * t).rounded()
        setAxFrame(win, x: x, y: y, w: w, h: h)
        usleep(sleepUs)
    }
    print("resize-sweep done steps=\(steps * 2)")
}

func cmdDragDivider(_ args: [String]) {
    guard args.count >= 6,
          let x0 = Double(args[0]),
          let y0 = Double(args[1]),
          let x1 = Double(args[2]),
          let y1 = Double(args[3]),
          let steps = Int(args[4]),
          let intervalMs = Double(args[5]),
          steps >= 2
    else { usage() }

    let src = CGEventSource(stateID: .privateState)
    let p0 = CGPoint(x: x0, y: y0)
    let dragEventNumber: Int64 = 1058
    CGWarpMouseCursorPosition(p0)
    if let move0 = CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: p0, mouseButton: .left) {
        move0.post(tap: .cghidEventTap)
    }
    usleep(40_000)
    if let down = CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: p0, mouseButton: .left) {
        down.setIntegerValueField(.mouseEventClickState, value: 1)
        down.setIntegerValueField(.mouseEventNumber, value: dragEventNumber)
        down.post(tap: .cghidEventTap)
    }
    usleep(40_000)

    let sleepUs = UInt32(max(intervalMs * 1000.0, 1000.0))
    var prev = p0
    for i in 1...steps {
        let t = Double(i) / Double(steps)
        let p = CGPoint(x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t)
        if let drag = CGEvent(mouseEventSource: src, mouseType: .leftMouseDragged, mouseCursorPosition: p, mouseButton: .left) {
            drag.setIntegerValueField(.mouseEventClickState, value: 1)
            drag.setIntegerValueField(.mouseEventNumber, value: dragEventNumber)
            drag.setIntegerValueField(.mouseEventDeltaX, value: Int64((p.x - prev.x).rounded()))
            drag.setIntegerValueField(.mouseEventDeltaY, value: Int64((p.y - prev.y).rounded()))
            drag.post(tap: .cghidEventTap)
        }
        prev = p
        usleep(sleepUs)
    }
    let oneWay = args.contains("--one-way")
    if !oneWay {
        for i in 1...steps {
            let t = Double(i) / Double(steps)
            let p = CGPoint(x: x1 + (x0 - x1) * t, y: y1 + (y0 - y1) * t)
            if let drag = CGEvent(mouseEventSource: src, mouseType: .leftMouseDragged, mouseCursorPosition: p, mouseButton: .left) {
                drag.setIntegerValueField(.mouseEventClickState, value: 1)
                drag.setIntegerValueField(.mouseEventNumber, value: dragEventNumber)
                drag.setIntegerValueField(.mouseEventDeltaX, value: Int64((p.x - prev.x).rounded()))
                drag.setIntegerValueField(.mouseEventDeltaY, value: Int64((p.y - prev.y).rounded()))
                drag.post(tap: .cghidEventTap)
            }
            prev = p
            usleep(sleepUs)
        }
    }
    if let up = CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: prev, mouseButton: .left) {
        up.setIntegerValueField(.mouseEventClickState, value: 1)
        up.setIntegerValueField(.mouseEventNumber, value: dragEventNumber)
        up.post(tap: .cghidEventTap)
    }
    print("drag-divider done steps=\(oneWay ? steps : steps * 2)")
}

func cmdInertialScroll(_ args: [String]) {
    guard args.count >= 6,
          let x = Double(args[0]),
          let y = Double(args[1]),
          let v0 = Double(args[2]),
          let decay = Double(args[3]),
          let frames = Int(args[4]),
          let intervalMs = Double(args[5]),
          frames >= 1
    else { usage() }

    let src = CGEventSource(stateID: .hidSystemState)
    let pos = CGPoint(x: x, y: y)
    CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: pos, mouseButton: .left)?
        .post(tap: .cghidEventTap)
    usleep(20_000)

    let sleepUs = UInt32(max(intervalMs * 1000.0, 1000.0))
    let directions: [Double] = [1.0, 1.0, -1.0]
    var totalEvents = 0
    for dir in directions {
        var vel = v0 * dir
        for _ in 0..<frames {
            let delta = Int32(vel.rounded())
            if delta == 0 { break }
            if let ev = CGEvent(scrollWheelEvent2Source: src, units: .pixel, wheelCount: 1, wheel1: delta, wheel2: 0, wheel3: 0) {
                ev.location = pos
                ev.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
                ev.post(tap: .cghidEventTap)
                totalEvents += 1
            }
            vel *= decay
            usleep(sleepUs)
        }
        usleep(80_000)
    }
    print("inertial-scroll done events=\(totalEvents)")
}

// Match the analyzer's sampled divider stripe and magenta prompt crop without PNG encoding.
struct PanePixelRegion {
    let right: Bool
    let sidebar: Int

    func sample(_ buffer: CVPixelBuffer) -> [String: Any]? {
        guard CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }
        let bytes = base.assumingMemoryBound(to: UInt8.self)
        let width = CVPixelBufferGetWidth(buffer)
        let height = CVPixelBufferGetHeight(buffer)
        let stride = CVPixelBufferGetBytesPerRow(buffer)
        let xCenter = (width + sidebar) / 2
        let yCenter = (height + 44) / 2
        guard width > max(xCenter + 190, 830), height > max(yCenter + 125, 650) else {
            return nil
        }

        func brightness(x: Int, y: Int) -> Int {
            let offset = y * stride + x * 4
            return Int(bytes[offset]) + Int(bytes[offset + 1]) + Int(bytes[offset + 2])
        }
        func median(_ values: [Int]) -> Double {
            let sorted = values.sorted()
            let mid = sorted.count / 2
            if sorted.count.isMultiple(of: 2) {
                return Double(sorted[mid - 1] + sorted[mid]) / 2
            }
            return Double(sorted[mid])
        }
        let signature = right
            ? (xCenter - 30..<xCenter + 30).map { x in
                median(Swift.stride(from: 200, through: 650, by: 50).map { y in brightness(x: x, y: y) })
            }
            : (yCenter - 30..<yCenter + 30).map { y in
                median(Swift.stride(from: 480, through: 830, by: 50).map { x in brightness(x: x, y: y) })
            }
        let promptX = right ? (xCenter - 25..<xCenter + 190) : (sidebar - 12..<sidebar + 190)
        let promptY = right ? (65..<160) : (yCenter + 12..<yCenter + 125)
        var promptPixels = 0
        for y in promptY {
            for x in promptX {
                let offset = y * stride + x * 4
                let blue = Int(bytes[offset])
                let green = Int(bytes[offset + 1])
                let red = Int(bytes[offset + 2])
                if red > 75, blue > 85, red > green + 15, blue > green + 22 {
                    promptPixels += 1
                }
            }
        }
        return ["signature": signature, "prompt_pixels": promptPixels]
    }
}

final class FrameCollector: NSObject, SCStreamOutput, @unchecked Sendable {
    let outDir: URL
    let ciContext = CIContext(options: nil)
    let lock = NSLock()
    var count = 0
    var records: [[String: Any]] = []
    let maxFrames: Int
    let writePng: Bool
    let displayTiming: Bool
    let paneRegion: PanePixelRegion?

    init(outDir: URL, maxFrames: Int, writePng: Bool, displayTiming: Bool, paneRegion: PanePixelRegion?) {
        self.outDir = outDir
        self.maxFrames = maxFrames
        self.writePng = writePng
        self.displayTiming = displayTiming
        self.paneRegion = paneRegion
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen else { return }
        guard let pixelBuf = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer).seconds
        var displayTime: Double?
        if displayTiming {
            guard let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false)
                    as? [[SCStreamFrameInfo: Any]],
                  let info = attachments.first,
                  let status = info[.status] as? Int,
                  status == SCFrameStatus.complete.rawValue,
                  let ticks = info[.displayTime] as? UInt64
            else { return }
            displayTime = CMClockMakeHostTimeFromSystemUnits(ticks).seconds
        }
        let w = CVPixelBufferGetWidth(pixelBuf)
        let h = CVPixelBufferGetHeight(pixelBuf)

        lock.lock()
        let idx = count
        if idx >= maxFrames {
            lock.unlock()
            return
        }
        count += 1
        lock.unlock()

        let filename = String(format: "frame-%04d.png", idx)
        if writePng {
            let ciImage = CIImage(cvPixelBuffer: pixelBuf)
            guard let cgImage = ciContext.createCGImage(ciImage, from: CGRect(x: 0, y: 0, width: w, height: h)) else { return }
            let url = outDir.appendingPathComponent(filename)
            if let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) {
                CGImageDestinationAddImage(dest, cgImage, nil)
                CGImageDestinationFinalize(dest)
            }
        }
        lock.lock()
        var record: [String: Any] = ["index": idx, "file": filename, "pts": pts, "w": w, "h": h]
        if let displayTime { record["display_time"] = displayTime }
        if let paneRegion {
            record["pane_pixels"] = paneRegion.sample(pixelBuf) ?? [:]
        }
        records.append(record)
        lock.unlock()
    }
}

func cmdCaptureFrames(_ args: [String]) async {
    guard args.count >= 4,
          let pid = pid_t(args[0]),
          let durationMs = Int(args[1]),
          let fps = Int(args[2])
    else { usage() }
    let outDir = URL(fileURLWithPath: args[3])
    let captureDisplay = args.contains("--display")
    let timestampsOnly = args.contains("--timestamps-only")
    let displayTiming = args.contains("--display-timing")
    var paneRegion: PanePixelRegion?
    if let index = args.firstIndex(of: "--pane-roi") {
        guard displayTiming, index + 2 < args.count, ["right", "down"].contains(args[index + 1]),
              let sidebar = Int(args[index + 2]), (12..<400).contains(sidebar)
        else { usage() }
        paneRegion = PanePixelRegion(right: args[index + 1] == "right", sidebar: sidebar)
    }
    try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

    _ = CGMainDisplayID()
    await MainActor.run {
        _ = NSApplication.shared
    }

    do {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let filter: SCContentFilter
        let cfg = SCStreamConfiguration()
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(max(fps, 1)))
        cfg.pixelFormat = kCVPixelFormatType_32BGRA
        cfg.queueDepth = 8
        cfg.showsCursor = false

        if captureDisplay {
            guard let display = content.displays.first else {
                fputs("capture-frames: no display found\n", stderr)
                exit(1)
            }
            filter = SCContentFilter(display: display, excludingWindows: [])
            cfg.width = display.width * 2
            cfg.height = display.height * 2
        } else {
            let matching = content.windows.filter {
                $0.owningApplication?.processID == pid && $0.frame.width > 100 && $0.frame.height > 100
            }
            guard let win = matching.first else {
                fputs("capture-frames: no shareable window for pid \(pid)\n", stderr)
                exit(1)
            }
            filter = SCContentFilter(desktopIndependentWindow: win)
            let scale: CGFloat = displayTiming ? 1 : 2
            cfg.width = max(Int(win.frame.width * scale), 200)
            cfg.height = max(Int(win.frame.height * scale), 200)
            cfg.scalesToFit = displayTiming
            cfg.captureResolution = displayTiming ? .nominal : .best
        }

        let maxFrames = min(max((durationMs * fps) / 1000 + 30, 30), 600)
        let collector = FrameCollector(outDir: outDir, maxFrames: maxFrames, writePng: !timestampsOnly && paneRegion == nil, displayTiming: displayTiming, paneRegion: paneRegion)
        let queue = DispatchQueue(label: "sh.sigo.bench.capture", qos: .userInteractive)
        let stream = SCStream(filter: filter, configuration: cfg, delegate: nil)
        try stream.addStreamOutput(collector, type: .screen, sampleHandlerQueue: queue)
        try await stream.startCapture()
        if displayTiming {
            print("capture_ready")
            fflush(stdout)
        }
        try await Task.sleep(nanoseconds: UInt64(durationMs) * 1_000_000)
        try await stream.stopCapture()

        let sorted = collector.records.sorted { ($0["index"] as? Int ?? 0) < ($1["index"] as? Int ?? 0) }
        var gapsMs: [Double] = []
        if sorted.count >= 2 {
            for i in 1..<sorted.count {
                let p0 = sorted[i - 1]["pts"] as? Double ?? 0
                let p1 = sorted[i]["pts"] as? Double ?? 0
                let gap = (p1 - p0) * 1000.0
                if gap > 0 && gap < 1000.0 {
                    gapsMs.append((gap * 1000.0).rounded() / 1000.0)
                }
            }
        }

        let manifest: [String: Any] = [
            "pid": pid,
            "fps": fps,
            "duration_ms": durationMs,
            "display_mode": captureDisplay,
            "frame_gaps_ms": gapsMs,
            "frames": sorted,
        ]
        let jsonData = try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted])
        try jsonData.write(to: outDir.appendingPathComponent("manifest.json"))
        print("capture-frames done count=\(sorted.count) out=\(outDir.path)")
    } catch {
        fputs("capture-frames error: \(error)\n", stderr)
        exit(1)
    }
}

func loadPngRGBA(_ url: URL) -> (Int, Int, [UInt8])? {
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
          let cg = CGImageSourceCreateImageAtIndex(src, 0, nil)
    else { return nil }
    let w = cg.width
    let h = cg.height
    var buf = [UInt8](repeating: 0, count: w * h * 4)
    let cs = CGColorSpaceCreateDeviceRGB()
    let info = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
    guard let ctx = CGContext(data: &buf, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: cs, bitmapInfo: info) else {
        return nil
    }
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
    return (w, h, buf)
}

/// Finds the gap between two panes: a narrow strip of the window ground, the color of the title bar's
/// empty middle. Focused, unfocused and ground colors can differ by only a few levels, so the strip is
/// matched against the ground itself instead of by its contrast to the panes.
func dividerPosition(_ w: Int, _ h: Int, _ pixels: [UInt8]) -> Int? {
    let rows = Array(stride(from: h * 4 / 5, to: h * 9 / 10, by: max(1, h / 160)))
    let scale = max(1, w / 1200)
    let ground = (3 * scale * w + w / 2) * 4
    func isGround(_ x: Int, _ y: Int) -> Bool {
        let offset = (y * w + x) * 4
        return (0..<3).allSatisfy { abs(Int(pixels[offset + $0]) - Int(pixels[ground + $0])) <= 3 }
    }
    let hits = ((w / 5)..<(w * 4 / 5)).filter { x in
        rows.count { isGround(x, $0) } * 10 >= rows.count * 9
    }
    guard let first = hits.first, let last = hits.last,
          hits.count >= 2 * scale, hits.count <= 10 * scale,
          last - first + 1 == hits.count else { return nil }
    return (first + last) / 2
}

func cmdAuditResize(_ args: [String]) {
    guard let dirPath = args.first else { usage() }
    let dir = URL(fileURLWithPath: dirPath)
    let files = ((try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? [])
        .filter { $0.lastPathComponent.hasPrefix("frame-") && $0.pathExtension == "png" }
        .sorted { $0.lastPathComponent < $1.lastPathComponent }

    var blankDetails: [[String: Any]] = []
    var staleDetails: [[String: Any]] = []
    var sizeChanges = 0
    let leftwardDrag = args.contains("--leftward-drag")
    var dividerXs: [Int] = []
    var prevDims: (Int, Int)? = nil
    var prevSig: UInt64? = nil

    for url in files {
        guard let (w, h, buf) = loadPngRGBA(url) else { continue }
        if leftwardDrag, let position = dividerPosition(w, h, buf) {
            dividerXs.append(position)
        }

        let y0 = min(Int(Double(h) * 0.16), max(h - 20, 0))
        let y1 = max(y0 + 1, Int(Double(h) * 0.74))
        let x0 = min(20, max(w / 10, 0))
        let x1 = max(x0 + 1, w - x0)

        let bgOff = (y0 * w + x0) * 4
        let bgR = Int(buf[bgOff]), bgG = Int(buf[bgOff + 1]), bgB = Int(buf[bgOff + 2])
        let stepY = max(1, (y1 - y0) / 60)
        let stepX = max(1, (x1 - x0) / 80)
        var fg = 0
        var total = 0
        var sig: UInt64 = 0

        var y = y0
        while y < y1 {
            let rowOff = y * w * 4
            var x = x0
            while x < x1 {
                let off = rowOff + x * 4
                let r = Int(buf[off]), g = Int(buf[off + 1]), b = Int(buf[off + 2])
                total += 1
                if abs(r - bgR) + abs(g - bgG) + abs(b - bgB) > 24 {
                    fg += 1
                }
                sig = (sig &* 131 &+ UInt64((r >> 3) ^ (g >> 2) ^ (b >> 3))) & 0xFFFFFFFF
                x += stepX
            }
            y += stepY
        }

        let fgRatio = Double(fg) / Double(max(total, 1))
        if fgRatio < 0.002 {
            blankDetails.append(["frame": url.lastPathComponent, "w": w, "h": h, "fg_ratio": (fgRatio * 100000).rounded() / 100000])
        }
        if let pd = prevDims, pd != (w, h) {
            sizeChanges += 1
            if prevSig == sig {
                staleDetails.append(["frame": url.lastPathComponent, "w": w, "h": h])
            }
        }
        prevDims = (w, h)
        prevSig = sig
    }

    let divMin = dividerXs.min() ?? 0
    let divMax = dividerXs.max() ?? 0
    var furthestLeft = dividerXs.first ?? 0
    var reversal = 0
    for x in dividerXs {
        furthestLeft = min(furthestLeft, x)
        reversal = max(reversal, x - furthestLeft)
    }
    let report: [String: Any] = [
        "mode": "resize",
        "frames_total": files.count,
        "size_changes": sizeChanges,
        "divider_frames_detected": dividerXs.count,
        "divider_x_min_px": divMin,
        "divider_x_max_px": divMax,
        "divider_span_px": leftwardDrag ? max(0, (dividerXs.first ?? 0) - divMin) : 0,
        "divider_reversal_px": reversal,
        "blank_frames": blankDetails.count,
        "blank_details": Array(blankDetails.prefix(10)),
        "stale_after_size_change": staleDetails.count,
        "stale_details": Array(staleDetails.prefix(10)),
        "pass": files.count > 0 && blankDetails.isEmpty && staleDetails.isEmpty,
    ]
    writeJson(report, outPath: outFlagPath(args))
}

func cmdAuditTear(_ args: [String]) {
    guard let dirPath = args.first else { usage() }
    let dir = URL(fileURLWithPath: dirPath)
    let files = ((try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? [])
        .filter { $0.lastPathComponent.hasPrefix("frame-") && $0.pathExtension == "png" }
        .sorted { $0.lastPathComponent < $1.lastPathComponent }

    var validBarFrames = 0
    var tearDetails: [[String: Any]] = []

    for url in files {
        guard let (w, h, buf) = loadPngRGBA(url) else { continue }
        // Stay strictly inside the terminal viewport (above the bottom Updates panel in windowed mode).
        let y0 = Int(Double(h) * 0.20)
        let y1 = Int(Double(h) * 0.74)
        let x0 = Int(Double(w) * 0.03)
        let x1 = Int(Double(w) * 0.97)
        var bars: [(Int, Int)] = []

        var y = y0
        while y < y1 {
            let rowOff = y * w * 4
            var firstX: Int? = nil
            var lastX: Int? = nil
            var x = x0
            while x < x1 {
                let off = rowOff + x * 4
                if buf[off] > 210 && buf[off + 1] > 210 && buf[off + 2] > 210 {
                    if firstX == nil { firstX = x }
                    lastX = x
                }
                x += 1
            }
            if let fx = firstX, let lx = lastX, (lx - fx) >= 8 {
                bars.append((y, fx))
            }
            y += 4
        }
        if bars.count < 20 { continue }
        validBarFrames += 1
        var jumps: [[String: Any]] = []
        for k in 1..<bars.count {
            let dx = bars[k].1 - bars[k - 1].1
            if abs(dx) >= 6 {
                jumps.append(["y": bars[k].0, "prev_x": bars[k - 1].1, "x": bars[k].1, "dx": dx])
            }
        }
        if !jumps.isEmpty {
            let minX = bars.map(\.1).min() ?? 0
            let maxX = bars.map(\.1).max() ?? 0
            tearDetails.append(["frame": url.lastPathComponent, "w": w, "h": h, "spread_px": maxX - minX, "jumps": Array(jumps.prefix(5))])
        }
    }

    let report: [String: Any] = [
        "mode": "tear",
        "frames_total": files.count,
        "valid_bar_frames": validBarFrames,
        "torn_frames": tearDetails.count,
        "tear_details": Array(tearDetails.prefix(10)),
        "pass": validBarFrames > 0 && tearDetails.isEmpty,
    ]
    writeJson(report, outPath: outFlagPath(args))
}

func printJsonLine(_ dict: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: dict, options: [.sortedKeys]),
          let text = String(data: data, encoding: .utf8)
    else { return }
    print(text)
    fflush(stdout)
}

func hostTimeToUptimeNs(_ ticks: UInt64) -> UInt64 {
    var timebase = mach_timebase_info_data_t()
    mach_timebase_info(&timebase)
    return ticks * UInt64(timebase.numer) / UInt64(timebase.denom)
}

/// Reports the display time of the first composited frame that contains the magenta startup marker.
final class MarkerWatcher: NSObject, SCStreamOutput {
    private let displayId: UInt32
    private let onClear: @Sendable () -> Void
    private var armed = false
    private var reported = false

    init(displayId: UInt32, onClear: @escaping @Sendable () -> Void) {
        self.displayId = displayId
        self.onClear = onClear
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, !reported,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false)
              as? [[SCStreamFrameInfo: Any]],
              let displayTime = attachments.first?[.displayTime] as? UInt64,
              let pixels = CMSampleBufferGetImageBuffer(sampleBuffer)
        else { return }
        let visible = markerSamples(pixels) > 300
        if !armed {
            // A marker left on screen by something else must never count as this launch.
            if !visible {
                armed = true
                onClear()
            }
            return
        }
        if visible {
            reported = true
            printJsonLine(["event": "marker", "display": displayId, "uptimeNs": hostTimeToUptimeNs(displayTime)])
        }
    }

    private func markerSamples(_ pixels: CVPixelBuffer) -> Int {
        CVPixelBufferLockBaseAddress(pixels, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pixels, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(pixels)?.assumingMemoryBound(to: UInt8.self) else { return 0 }
        let stride = CVPixelBufferGetBytesPerRow(pixels)
        var hits = 0
        for y in Swift.stride(from: 0, to: CVPixelBufferGetHeight(pixels), by: 4) {
            for x in Swift.stride(from: 0, to: CVPixelBufferGetWidth(pixels), by: 4) {
                let offset = y * stride + x * 4
                if base[offset] > 200, base[offset + 1] < 90, base[offset + 2] > 200 { hits += 1 }
            }
        }
        return hits
    }
}

/// Watches every display at up to 120 fps. Prints `ready` once each display is captured without the
/// marker, answers each stdin line with the current uptime clock, and exits when stdin closes.
func cmdWatchMarker() async {
    _ = CGMainDisplayID()
    do {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let (cleared, clearedContinuation) = AsyncStream.makeStream(of: Void.self)
        var streams: [SCStream] = []
        var watchers: [MarkerWatcher] = []
        for display in content.displays {
            let cfg = SCStreamConfiguration()
            cfg.width = display.width
            cfg.height = display.height
            cfg.minimumFrameInterval = CMTime(value: 1, timescale: 120)
            cfg.pixelFormat = kCVPixelFormatType_32BGRA
            cfg.queueDepth = 8
            cfg.showsCursor = false
            let watcher = MarkerWatcher(displayId: display.displayID) { clearedContinuation.yield() }
            let stream = SCStream(
                filter: SCContentFilter(display: display, excludingWindows: []), configuration: cfg, delegate: nil
            )
            let queue = DispatchQueue(label: "sh.sigo.bench.marker.\(display.displayID)", qos: .userInteractive)
            try stream.addStreamOutput(watcher, type: .screen, sampleHandlerQueue: queue)
            try await stream.startCapture()
            streams.append(stream)
            watchers.append(watcher)
        }
        guard !streams.isEmpty else {
            fputs("watch-marker: no display found\n", stderr)
            exit(1)
        }
        var remaining = streams.count
        for await _ in cleared {
            remaining -= 1
            if remaining == 0 { break }
        }
        printJsonLine(["event": "ready"])
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            Thread.detachNewThread {
                while readLine() != nil {
                    printJsonLine(["event": "clock", "uptimeNs": clock_gettime_nsec_np(CLOCK_UPTIME_RAW)])
                }
                done.resume()
            }
        }
        withExtendedLifetime((streams, watchers)) {}
    } catch {
        fputs("watch-marker error: \(error)\n", stderr)
        exit(1)
    }
}

/// Finds an element of a window by its accessibility identifier, where one `*` stands for anything.
func axElement(_ root: AXUIElement, id: String) -> CGRect? {
    let parts = id.split(separator: "*", maxSplits: 1, omittingEmptySubsequences: false)
    let matches = { (found: String) in
        parts.count == 2 ? found.hasPrefix(parts[0]) && found.hasSuffix(parts[1]) : found == id
    }
    var queue = [root]
    var next = 0
    var near: [String] = []
    while next < queue.count {
        let element = queue[next]
        next += 1
        var value: AnyObject?
        if AXUIElementCopyAttributeValue(element, kAXIdentifierAttribute as CFString, &value) == .success,
           let found = value as? String {
            if matches(found) {
                var position: AnyObject?
                var size: AnyObject?
                AXUIElementCopyAttributeValue(element, kAXPositionAttribute as CFString, &position)
                AXUIElementCopyAttributeValue(element, kAXSizeAttribute as CFString, &size)
                var frame = CGRect.zero
                guard let position, let size,
                      AXValueGetValue(position as! AXValue, .cgPoint, &frame.origin),
                      AXValueGetValue(size as! AXValue, .cgSize, &frame.size)
                else { return nil }
                return frame
            }
            if found.prefix(4) == id.prefix(4) { near.append(found) }
        }
        var children: AnyObject?
        if AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &children) == .success,
           let children = children as? [AXUIElement] {
            queue.append(contentsOf: children)
        }
    }
    fputs("click-to-pixel: no element \(id) among \(near.joined(separator: " "))\n", stderr)
    return nil
}

/// One channel of a window's frames with the time each was shown, kept while a click is measured.
final class WindowFrames: NSObject, SCStreamOutput {
    struct Frame {
        let ms: Double
        let pixels: [UInt8]
    }

    let width: Int
    let height: Int
    private let lock = NSLock()
    private var frames: [Frame] = []
    private var keeping = false

    init(width: Int, height: Int) {
        self.width = width
        self.height = height
    }

    func stream(_: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of _: SCStreamOutputType) {
        guard let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
            as? [[SCStreamFrameInfo: Any]])?.first,
            info[.status] as? Int == SCFrameStatus.complete.rawValue,
            let shown = info[.displayTime] as? UInt64,
            let buffer = sample.imageBuffer
        else { return }
        CVPixelBufferLockBaseAddress(buffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(buffer)?.assumingMemoryBound(to: UInt8.self) else { return }
        let stride = CVPixelBufferGetBytesPerRow(buffer)
        var green = [UInt8](repeating: 0, count: width * height)
        for y in 0..<height {
            for x in 0..<width { green[y * width + x] = base[y * stride + x * 4 + 1] }
        }
        lock.withLock {
            // Until a click only the latest frame matters: it is what the click changes.
            if !keeping { frames.removeAll(keepingCapacity: true) }
            frames.append(Frame(ms: Double(hostTimeToUptimeNs(shown)) / 1e6, pixels: green))
        }
    }

    func start() { lock.withLock { keeping = true } }

    func take() -> [Frame] {
        lock.withLock {
            keeping = false
            defer { frames = Array(frames.suffix(1)) }
            return frames
        }
    }

    /// Pixels that differ by more than `step`. A row in front is only a little lighter than the others.
    func changed(_ a: Frame, _ b: Frame, in area: CGRect, step: Int) -> Int {
        var count = 0
        for y in max(0, Int(area.minY))..<min(height, Int(area.maxY)) {
            for x in max(0, Int(area.minX))..<min(width, Int(area.maxX))
            where abs(Int(a.pixels[y * width + x]) - Int(b.pixels[y * width + x])) > step { count += 1 }
        }
        return count
    }
}

/// Clicks two elements in turn with the real mouse. For each click it reports how long after the
/// button went down the pressed element and the region of the content showed most of their change.
func cmdClickToPixel(_ args: [String]) async {
    let roi = args.count >= 3 ? args[2].split(separator: ",").compactMap { Double($0) } : []
    guard args.count >= 5, let pid = pid_t(args[0]), let rounds = Int(args[1]), roi.count == 4 else { usage() }
    let content = CGRect(x: roi[0], y: roi[1], width: roi[2], height: roi[3])
    func fail(_ message: String) -> Never {
        fputs("click-to-pixel: \(message)\n", stderr)
        exit(1)
    }
    func post(_ type: CGEventType, _ point: CGPoint) {
        let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left)
        if type != .mouseMoved { event?.setIntegerValueField(.mouseEventClickState, value: 1) }
        event?.post(tap: .cghidEventTap)
    }
    func mouse() -> CGPoint { CGEvent(source: nil)?.location ?? .zero }
    // `NSRunningApplication` never updates here: this process runs no event loop.
    let app = AXUIElementCreateApplication(pid)
    func isInFront() -> Bool {
        var value: AnyObject?
        AXUIElementCopyAttributeValue(app, kAXFrontmostAttribute as CFString, &value)
        return value as? Bool == true
    }
    /// A row out of sight has a place too, where another app may be.
    func isOverApp(_ point: CGPoint) -> Bool {
        var hit: AXUIElement?
        var owner: pid_t = 0
        AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &hit)
        return hit.map { AXUIElementGetPid($0, &owner) == .success && owner == pid } ?? false
    }

    _ = CGMainDisplayID()
    guard let axWindow = firstAxWindow(pid: pid) else { fail("no window") }
    do {
        let shareable = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let window = shareable.windows.first(where: {
            $0.owningApplication?.processID == pid && $0.frame.width > 100 && $0.frame.height > 100
        }) else { fail("no shareable window") }
        let frames = WindowFrames(width: Int(window.frame.width), height: Int(window.frame.height))
        let config = SCStreamConfiguration()
        config.width = frames.width
        config.height = frames.height
        config.minimumFrameInterval = CMTime(value: 1, timescale: 120)
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.queueDepth = 8
        config.showsCursor = false
        let stream = SCStream(filter: SCContentFilter(desktopIndependentWindow: window), configuration: config, delegate: nil)
        try stream.addStreamOutput(frames, type: .screen, sampleHandlerQueue: DispatchQueue(label: "sh.sigo.bench.click", qos: .userInteractive))
        try await stream.startCapture()

        AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
        try await Task.sleep(nanoseconds: 600_000_000)
        let home = mouse()
        var clicks: [[String: Any]] = []
        // The first click of each element opens it, which is measured apart.
        for index in 0..<(rounds + 1) * 2 {
            let id = args[3 + index % 2]
            guard let element = axElement(axWindow, id: id) else { exit(1) }
            let point = CGPoint(x: element.midX, y: element.midY)
            guard isOverApp(point) else { fail("\(id) at \(point) is covered or out of sight") }
            post(.mouseMoved, point)
            // Hover and the frames it causes are over by then.
            try await Task.sleep(nanoseconds: 450_000_000)
            guard hypot(point.x - mouse().x, point.y - mouse().y) < 3 else { fail("the mouse was moved") }
            guard isInFront() else { fail("the app is not in front") }
            frames.start()
            let down = Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e6
            post(.leftMouseDown, point)
            try await Task.sleep(nanoseconds: 60_000_000)
            post(.leftMouseUp, point)
            try await Task.sleep(nanoseconds: 440_000_000)
            let taken = frames.take()
            guard let before = taken.last(where: { $0.ms <= down }) ?? taken.first, let last = taken.last else { fail("no frames") }
            let after = taken.filter { $0.ms > down }
            func shown(_ area: CGRect, step: Int) -> Double? {
                let whole = frames.changed(before, last, in: area, step: step)
                guard whole > 40 else { return nil }
                return after.first { frames.changed($0, last, in: area, step: step) * 4 <= whole }.map { $0.ms - down }
            }
            var click: [String: Any] = ["element": id, "first": index < 2, "frames": after.count]
            click["elementMs"] = shown(element.offsetBy(dx: -window.frame.minX, dy: -window.frame.minY), step: 3)
            click["contentMs"] = shown(content, step: 12)
            clicks.append(click)
        }
        try await stream.stopCapture()
        post(.mouseMoved, home)
        writeJson(["clicks": clicks])
    } catch {
        fail("\(error)")
    }
}

@main
struct DesktopDriver {
    static func main() async {
        let args = Array(CommandLine.arguments.dropFirst())
        guard let cmd = args.first else { usage() }
        let rest = Array(args.dropFirst())
        switch cmd {
        case "activate": cmdActivate(rest)
        case "winlist": cmdWinlist(rest)
        case "move-resize": cmdMoveResize(rest)
        case "click": cmdClick(rest)
        case "key": cmdKey(rest)
        case "guarded-key":
            guard let value = rest.first, let pid = pid_t(value) else { usage() }
            cmdKey(Array(rest.dropFirst()), target: pid)
        case "input-source":
            let source = TISCopyCurrentKeyboardInputSource().takeRetainedValue()
            guard let identifier = TISGetInputSourceProperty(source, kTISPropertyInputSourceID) else { exit(1) }
            print(Unmanaged<CFString>.fromOpaque(identifier).takeUnretainedValue())
        case "secure-input": print(IsSecureEventInputEnabled() ? "active" : "inactive")
        case "idle":
            print(CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .keyDown))
        case "display-cadence": cmdDisplayCadence(rest)
        case "displays": cmdDisplays()
        case "resize-sweep": cmdResizeSweep(rest)
        case "drag-divider": cmdDragDivider(rest)
        case "inertial-scroll": cmdInertialScroll(rest)
        case "capture-frames": await cmdCaptureFrames(rest)
        case "click-to-pixel": await cmdClickToPixel(rest)
        case "watch-marker": await cmdWatchMarker()
        case "audit-resize": cmdAuditResize(rest)
        case "audit-tear": cmdAuditTear(rest)
        default: usage()
        }
    }
}
