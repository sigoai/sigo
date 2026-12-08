// Key-to-pixel capture helper (macOS). Compiled and invoked by cli.ts; do not run directly.
//
// Performs three steps:
// 1. Resize the target terminal window to a uniform size (via Accessibility API) and verify it is frontmost;
// 2. Capture the measurement ROI in the window at display refresh rate with ScreenCaptureKit, counting changed pixels vs baseline per frame;
// 3. Inject synthetic keystrokes via HID event stream, record the injection timestamp, collect all frames within the timeout window, and send backspace to clear the character.
//
// Outputs one JSON object per line on stdout: first {"type":"env",...}, then one {"type":"sample",...} per sample.
// All timestamps are nanoseconds converted from mach absolute time, sharing the same clock as SCStreamFrameInfo.displayTime.
// Determining "when the character appeared" is done in detect.ts from the raw frame sequence so thresholds can be tuned later.
//
// Requires: Screen Recording permission (capture) and Accessibility permission (window resize, key injection) granted to the running terminal or host process.

import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CoreMedia
import CoreVideo
import Foundation
import ScreenCaptureKit

struct Options {
  var preflight = false
  var prompt = false
  var bundleId = ""
  // Target a specific process (when multiple instances share a bundle ID, e.g. daily Electron and the test Electron instance; SIGO-190)
  var pid: pid_t? = nil
  var samples = 120
  var warmup = 5
  var windowSize = CGSize(width: 1200, height: 800)
  // Measurement ROI relative to the window top-left in pt; nil uses the full window minus titleInset
  var roi: CGRect? = nil
  var titleInset: CGFloat = 52
  var keyCode: CGKeyCode = 7  // kVK_ANSI_X
  var eraseKeyCode: CGKeyCode = 51  // kVK_Delete
  var settleMs = 150
  var timeoutMs = 500
  // Per-pixel luma delta threshold to count as changed, filtering out minor compositor color drift
  var lumaThreshold = 32
  // Input source ID to select once the target is frontmost (e.g. com.apple.keylayout.ABC). Per-app IMEs switch
  // back to Pinyin whenever the target activates, so the source must be selected in the target's context (SIGO-346).
  var selectInputSource: String? = nil
}

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data("k2p-capture: \(message)\n".utf8))
  exit(1)
}

func parseOptions() -> Options {
  var o = Options()
  var args = CommandLine.arguments.dropFirst().makeIterator()
  func next(_ flag: String) -> String {
    guard let v = args.next() else { fail("\(flag) 缺参数") }
    return v
  }
  func int(_ flag: String) -> Int {
    guard let v = Int(next(flag)) else { fail("\(flag) 需要整数") }
    return v
  }
  while let a = args.next() {
    switch a {
    case "--preflight": o.preflight = true
    case "--prompt": o.prompt = true
    case "--bundle-id": o.bundleId = next(a)
    case "--pid": o.pid = pid_t(int(a))
    case "--samples": o.samples = int(a)
    case "--warmup": o.warmup = int(a)
    case "--settle-ms": o.settleMs = int(a)
    case "--timeout-ms": o.timeoutMs = int(a)
    case "--luma-threshold": o.lumaThreshold = int(a)
    case "--title-inset": o.titleInset = CGFloat(int(a))
    case "--key-code": o.keyCode = CGKeyCode(int(a))
    case "--select-input-source": o.selectInputSource = next(a)
    case "--window":
      let p = next(a).split(separator: "x").compactMap { Double($0) }
      guard p.count == 2 else { fail("--window 形如 1200x800") }
      o.windowSize = CGSize(width: p[0], height: p[1])
    case "--roi":
      let p = next(a).split(separator: ",").compactMap { Double($0) }
      guard p.count == 4 else { fail("--roi 形如 x,y,w,h") }
      o.roi = CGRect(x: p[0], y: p[1], width: p[2], height: p[3])
    default: fail("未知参数 \(a)")
    }
  }
  return o
}

func emit(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else {
    fail("JSON 序列化失败")
  }
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
}

var timebase: mach_timebase_info_data_t = {
  var t = mach_timebase_info_data_t()
  mach_timebase_info(&t)
  return t
}()

func machToNs(_ ticks: UInt64) -> UInt64 { ticks * UInt64(timebase.numer) / UInt64(timebase.denom) }
func nowNs() -> UInt64 { machToNs(mach_absolute_time()) }

// MARK: - Window

func focusedWindowFrame(pid: pid_t, resizeTo size: CGSize) -> CGRect {
  let app = AXUIElementCreateApplication(pid)
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &value) == .success,
    let raw = value, CFGetTypeID(raw) == AXUIElementGetTypeID()
  else { fail("读不到目标应用的焦点窗口（辅助功能权限？窗口是否打开？）") }
  let window = raw as! AXUIElement  // Verified via CFGetTypeID
  var target = size
  if let sizeValue = AXValueCreate(.cgSize, &target) {
    AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, sizeValue)
  }
  Thread.sleep(forTimeInterval: 0.3)
  var position = CGPoint.zero
  var actual = CGSize.zero
  var pos: CFTypeRef?
  var sz: CFTypeRef?
  if AXUIElementCopyAttributeValue(window, kAXPositionAttribute as CFString, &pos) == .success, let pos {
    AXValueGetValue(pos as! AXValue, .cgPoint, &position)  // AX position attribute is always an AXValue
  }
  if AXUIElementCopyAttributeValue(window, kAXSizeAttribute as CFString, &sz) == .success, let sz {
    AXValueGetValue(sz as! AXValue, .cgSize, &actual)  // AX size attribute is always an AXValue
  }
  return CGRect(origin: position, size: actual)
}

func screen(for displayID: CGDirectDisplayID) -> NSScreen? {
  NSScreen.screens.first {
    ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
  }
}

// MARK: - Capture

final class FrameSink: NSObject, SCStreamOutput, @unchecked Sendable {
  // All mutable state is accessed only on queue
  let queue = DispatchQueue(label: "k2p.frames")
  private let lumaThreshold: Int
  private var current: [UInt8] = []
  private var baseline: [UInt8] = []
  private var recording = false
  private var recorded: [[String: Any]] = []
  private(set) var lastFrameNs: UInt64 = 0
  private(set) var lastChangeNs: UInt64 = 0
  private(set) var frameCount = 0
  private(set) var changeCount = 0

  init(lumaThreshold: Int) { self.lumaThreshold = lumaThreshold }

  func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen,
      let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false)
        as? [[SCStreamFrameInfo: Any]],
      let info = attachments.first,
      let statusRaw = info[.status] as? Int,
      SCFrameStatus(rawValue: statusRaw) == .complete,
      let displayTime = info[.displayTime] as? UInt64,
      let pixels = CMSampleBufferGetImageBuffer(sampleBuffer)
    else { return }
    let luma = Self.luma(of: pixels)
    let at = machToNs(displayTime)
    let roiChanged = current.isEmpty || changed(luma, current) > 0
    current = luma
    lastFrameNs = at
    frameCount += 1
    if roiChanged {
      lastChangeNs = at
      changeCount += 1
    }
    if recording {
      recorded.append(["at": at, "changedPixels": changed(luma, baseline)])
    }
  }

  private func changed(_ a: [UInt8], _ b: [UInt8]) -> Int {
    guard a.count == b.count else { return a.count }
    var n = 0
    for i in 0..<a.count where abs(Int(a[i]) - Int(b[i])) > lumaThreshold { n += 1 }
    return n
  }

  private static func luma(of buffer: CVPixelBuffer) -> [UInt8] {
    CVPixelBufferLockBaseAddress(buffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(buffer) else { return [] }
    let width = CVPixelBufferGetWidth(buffer)
    let height = CVPixelBufferGetHeight(buffer)
    let stride = CVPixelBufferGetBytesPerRow(buffer)
    let bytes = base.assumingMemoryBound(to: UInt8.self)
    var out = [UInt8](repeating: 0, count: width * height)
    for y in 0..<height {
      let row = bytes + y * stride
      for x in 0..<width {
        let p = row + x * 4  // BGRA
        let r = Int(p[2]) * 77
        let g = Int(p[1]) * 150
        let b = Int(p[0]) * 29
        out[y * width + x] = UInt8((r + g + b) >> 8)
      }
    }
    return out
  }

  func begin() {
    queue.sync {
      baseline = current
      recorded = []
      recording = true
    }
  }

  func end() -> [[String: Any]] {
    queue.sync {
      recording = false
      return recorded
    }
  }

  func snapshot() -> (lastFrameNs: UInt64, lastChangeNs: UInt64, frameCount: Int, changeCount: Int) {
    queue.sync { (lastFrameNs, lastChangeNs, frameCount, changeCount) }
  }
}

func postKey(_ code: CGKeyCode) {
  let source = CGEventSource(stateID: .hidSystemState)
  CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true)?.post(tap: .cghidEventTap)
  CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false)?.post(tap: .cghidEventTap)
}

func sleepMs(_ ms: Int) async { try? await Task.sleep(nanoseconds: UInt64(ms) * 1_000_000) }

// Check whether the current input source is a direct keyboard layout (ABC, U.S., etc.). IMEs like Pinyin capture injected 'x' into composition
// (showing only preedit or candidate window so the shell receives nothing), which does not measure echo; input source follows the frontmost app, so check when target is frontmost (SIGO-296).
func plainKeyboardLayout() -> (ok: Bool, name: String) {
  guard let source = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue() else { return (false, "未知") }
  func property(_ key: CFString) -> String? {
    guard let raw = TISGetInputSourceProperty(source, key) else { return nil }
    return Unmanaged<CFString>.fromOpaque(raw).takeUnretainedValue() as String
  }
  let name = property(kTISPropertyLocalizedName) ?? property(kTISPropertyInputSourceID) ?? "未知"
  return (property(kTISPropertyInputSourceType) == (kTISTypeKeyboardLayout as String), name)
}

// Wait until pixels in the ROI settle: no pixel change within settleMs (avoiding 0px frames from other busy panes on screen dragging waitQuiet to the 3s timeout, SIGO-323).
// since is the timestamp when a key was just injected: the resulting frame may not have arrived yet, and checking only "time since last change" would return immediately on an idle screen (SIGO-296).
func waitQuiet(_ sink: FrameSink, settleMs: Int, since: UInt64 = 0) async {
  let deadline = nowNs() + 3_000_000_000
  while nowNs() < deadline {
    // displayTime is the scheduled presentation time of the frame and may be later than now: compare before subtracting to avoid UInt64 underflow (fixed in SIGO-190)
    let now = nowNs()
    let last = max(sink.snapshot().lastChangeNs, since)
    if now > last && now - last >= UInt64(settleMs) * 1_000_000 { return }
    await sleepMs(10)
  }
}

// Select an enabled input source by ID for the frontmost app; false when it is not installed or selection fails.
func selectInputSource(_ id: String) -> Bool {
  let filter = [kTISPropertyInputSourceID as String: id] as CFDictionary
  guard let list = TISCreateInputSourceList(filter, false)?.takeRetainedValue() as? [TISInputSource],
    let source = list.first
  else { return false }
  return TISSelectInputSource(source) == noErr
}

func currentInputSource() -> (id: String, isAsciiLayout: Bool) {
  guard let source = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue() else {
    return ("unknown", false)
  }
  let id =
    TISGetInputSourceProperty(source, kTISPropertyInputSourceID)
    .map { Unmanaged<CFString>.fromOpaque($0).takeUnretainedValue() as String }
    ?? "unknown"
  let type =
    TISGetInputSourceProperty(source, kTISPropertyInputSourceType)
    .map { Unmanaged<CFString>.fromOpaque($0).takeUnretainedValue() as String }
  let ascii =
    TISGetInputSourceProperty(source, kTISPropertyInputSourceIsASCIICapable)
    .map { CFBooleanGetValue(Unmanaged<CFBoolean>.fromOpaque($0).takeUnretainedValue()) }
    ?? false
  let isLayout = type == (kTISTypeKeyboardLayout as String)
  return (id, isLayout && ascii)
}

@main
struct Capture {
  static func main() async {
    let o = parseOptions()
    if o.preflight {
      if o.prompt {
        _ = CGRequestScreenCaptureAccess()
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(options)
        _ = CGRequestPostEventAccess()
      }
      let inputSource = currentInputSource()
      emit([
        "type": "preflight",
        "screenCapture": CGPreflightScreenCaptureAccess(),
        "accessibility": AXIsProcessTrusted(),
        "postEvents": CGPreflightPostEventAccess(),
        "inputSourceId": inputSource.id,
        "isAsciiLayout": inputSource.isAsciiLayout,
      ])
      return
    }
    guard !o.bundleId.isEmpty || o.pid != nil else { fail("缺 --bundle-id 或 --pid") }
    guard CGPreflightScreenCaptureAccess() else { fail("没有屏幕录制权限") }
    guard AXIsProcessTrusted() else { fail("没有辅助功能权限") }
    let found = o.pid.flatMap { NSRunningApplication(processIdentifier: $0) }
      ?? NSRunningApplication.runningApplications(withBundleIdentifier: o.bundleId).first
    guard let app = found else {
      fail("\(o.pid.map { "进程 \($0)" } ?? o.bundleId) 没在运行，先打开终端并停在 shell 提示符")
    }
    app.activate()
    await sleepMs(500)
    if let id = o.selectInputSource {
      guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier else {
        fail("target is not frontmost, refusing to switch the input source")
      }
      guard selectInputSource(id) else { fail("cannot select input source \(id); is it enabled in System Settings?") }
      await sleepMs(200)
    }
    let windowFrame = focusedWindowFrame(pid: app.processIdentifier, resizeTo: o.windowSize)
    let roiInWindow =
      o.roi
      ?? CGRect(x: 0, y: o.titleInset, width: windowFrame.width, height: windowFrame.height - o.titleInset)
    let roi = roiInWindow.offsetBy(dx: windowFrame.minX, dy: windowFrame.minY)

    let content: SCShareableContent
    do {
      content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    } catch { fail("读不到可采集内容：\(error)") }
    let center = CGPoint(x: roi.midX, y: roi.midY)
    guard let display = content.displays.first(where: { $0.frame.contains(center) }) else {
      fail("找不到窗口所在显示器")
    }
    let nsScreen = screen(for: display.displayID)
    let refreshHz = nsScreen?.maximumFramesPerSecond ?? Int(CGDisplayCopyDisplayMode(display.displayID)?.refreshRate ?? 0)

    let config = SCStreamConfiguration()
    config.sourceRect = roi.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
    // Capture at pt resolution (1x): glyphs still change dozens of pixels while minimizing per-frame comparison cost
    config.width = Int(roi.width)
    config.height = Int(roi.height)
    config.minimumFrameInterval = CMTime(value: 1, timescale: 240)
    config.pixelFormat = kCVPixelFormatType_32BGRA
    config.showsCursor = false
    config.queueDepth = 6

    let sink = FrameSink(lumaThreshold: o.lumaThreshold)
    let filter = SCContentFilter(display: display, excludingWindows: [])
    let stream = SCStream(filter: filter, configuration: config, delegate: nil)
    do {
      try stream.addStreamOutput(sink, type: .screen, sampleHandlerQueue: sink.queue)
      try await stream.startCapture()
    } catch { fail("启动采集失败：\(error)") }
    await sleepMs(500)
    guard sink.snapshot().frameCount > 0 else { fail("采集没有出帧") }

    emit([
      "type": "env", "refreshHz": refreshHz, "display": nsScreen?.localizedName ?? "display \(display.displayID)",
      "window": ["width": windowFrame.width, "height": windowFrame.height],
      "appVersion": Bundle(url: app.bundleURL ?? URL(fileURLWithPath: "/"))?
        .infoDictionary?["CFBundleShortVersionString"] as? String ?? "unknown",
    ])

    for index in 0..<(o.warmup + o.samples) {
      // Prevent sending keystrokes to another app: confirm the target is still frontmost before each injection.
      // If another app briefly steals focus (e.g., parallel desktop tests opening/closing windows), passively wait up to 60s for it to return focus without stealing it back
      // (to avoid disrupting other tests), then re-activate the target once. Pre-injection guard remains unchanged: only send keys when target is frontmost (SIGO-190).
      if NSWorkspace.shared.frontmostApplication?.processIdentifier != app.processIdentifier {
        var waited = 0
        while waited < 120 && NSWorkspace.shared.frontmostApplication?.processIdentifier != app.processIdentifier {
          await sleepMs(500)
          waited += 1
        }
        if NSWorkspace.shared.frontmostApplication?.processIdentifier != app.processIdentifier {
          app.activate()
          await sleepMs(500)
        }
        FileHandle.standardError.write(Data("k2p-capture: 第 \(index) 次前目标失去前台，等了 \(waited / 2) 秒\n".utf8))
        await sleepMs(300)
      }
      guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier else {
        try? await stream.stopCapture()
        fail("目标应用不在最前，已停止（第 \(index) 次）")
      }
      var layout = plainKeyboardLayout()
      // A per-app IME may have switched back while the target was briefly inactive: reselect once in its context.
      if !layout.ok, let id = o.selectInputSource, selectInputSource(id) {
        await sleepMs(200)
        layout = plainKeyboardLayout()
      }
      guard layout.ok else {
        try? await stream.stopCapture()
        fail("当前输入源是「\(layout.name)」，注入的按键会进输入法组字而不是回显；切到 ABC 或 U.S. 再测（第 \(index) 次）")
      }
      await waitQuiet(sink, settleMs: o.settleMs)
      sink.begin()
      let keyDownAt = nowNs()
      postKey(o.keyCode)
      await sleepMs(o.timeoutMs)
      let frames = sink.end()
      if index >= o.warmup {
        emit(["type": "sample", "index": index - o.warmup, "keyDownAt": keyDownAt, "frames": frames])
      }
      // Likewise send backspace only when target is frontmost (wait for it to return; stop if not regained, to avoid backspacing in another app)
      var erasable = 0
      while erasable < 120 && NSWorkspace.shared.frontmostApplication?.processIdentifier != app.processIdentifier {
        await sleepMs(500)
        erasable += 1
      }
      guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier else {
        try? await stream.stopCapture()
        fail("目标应用不在最前，已停止（第 \(index) 次退格前）")
      }
      let erasedAt = nowNs()
      let beforeEraseChanges = sink.snapshot().changeCount
      postKey(o.eraseKeyCode)
      // Wait until backspace actually changes pixels in the ROI for at least one frame (up to 450ms, covering ~260ms high-load multi-pane latency),
      // so waitQuiet does not mistake the previous idle period for completed erasure and cause cross-talk with the next keystroke.
      let eraseDeadline = nowNs() + 450_000_000
      while nowNs() < eraseDeadline && sink.snapshot().changeCount == beforeEraseChanges {
        await sleepMs(10)
      }
      await waitQuiet(sink, settleMs: o.settleMs, since: erasedAt)
    }
    try? await stream.stopCapture()
  }
}
