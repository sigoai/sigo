// Throughput benchmark capture helper (macOS, SIGO-318). Compiled and invoked by throughput.ts.
//
// Workflow:
// 1. Activate the target app, and move/resize its window to a uniform size as needed (default 1200x800 pt);
// 2. Capture the ROI via ScreenCaptureKit, counting pixels matching the end marker color (RGB 0,255,128) and pixels changed from the previous frame;
// 3. Before each run, clear the screen and wait until the end marker disappears and the screen is idle, type the preset ASCII command, record the mach absolute time when Return is injected,
//    and continue capturing until the end marker reaches the threshold and stabilizes, or times out;
// 4. Emit one JSON object per line on stdout (env / run), and write all raw frame sequences to disk for post-hoc verification.

import AppKit
import ApplicationServices
import CoreMedia
import CoreVideo
import Foundation
import ScreenCaptureKit

struct Options {
  var moveOnly = false
  var bundleId = ""
  var pid: pid_t? = nil
  var runs = 5
  var warmup = 1
  var windowSize = CGSize(width: 1200, height: 800)
  var moveOrigin: CGPoint? = nil
  var roi: CGRect? = nil
  var titleInset: CGFloat = 52
  var command = ""
  var clearCommand = "clear"
  var settleMs = 350
  var postMarkerMs = 180
  var timeoutMs = 120_000
  var minMarkerPixels = 1500
  var lumaThreshold = 32
}

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data("throughput-capture: \(message)\n".utf8))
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
    case "--move-only": o.moveOnly = true
    case "--bundle-id": o.bundleId = next(a)
    case "--pid": o.pid = pid_t(int(a))
    case "--runs": o.runs = int(a)
    case "--warmup": o.warmup = int(a)
    case "--command": o.command = next(a)
    case "--clear-command": o.clearCommand = next(a)
    case "--settle-ms": o.settleMs = int(a)
    case "--post-marker-ms": o.postMarkerMs = int(a)
    case "--timeout-ms": o.timeoutMs = int(a)
    case "--min-marker-pixels": o.minMarkerPixels = int(a)
    case "--title-inset": o.titleInset = CGFloat(int(a))
    case "--window":
      let p = next(a).split(separator: "x").compactMap { Double($0) }
      guard p.count == 2 else { fail("--window 形如 1200x800") }
      o.windowSize = CGSize(width: p[0], height: p[1])
    case "--move-to":
      let p = next(a).split(separator: ",").compactMap { Double($0) }
      guard p.count == 2 else { fail("--move-to 形如 x,y") }
      o.moveOrigin = CGPoint(x: p[0], y: p[1])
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

func configureWindow(pid: pid_t, resizeTo size: CGSize, moveTo origin: CGPoint?) -> CGRect {
  let app = AXUIElementCreateApplication(pid)
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &value) == .success,
    let raw = value, CFGetTypeID(raw) == AXUIElementGetTypeID()
  else { fail("读不到目标应用的焦点窗口（辅助功能权限？窗口是否打开？）") }
  let window = raw as! AXUIElement
  if var posTarget = origin, let posValue = AXValueCreate(.cgPoint, &posTarget) {
    AXUIElementSetAttributeValue(window, kAXPositionAttribute as CFString, posValue)
    Thread.sleep(forTimeInterval: 0.2)
  }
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
    AXValueGetValue(pos as! AXValue, .cgPoint, &position)
  }
  if AXUIElementCopyAttributeValue(window, kAXSizeAttribute as CFString, &sz) == .success, let sz {
    AXValueGetValue(sz as! AXValue, .cgSize, &actual)
  }
  return CGRect(origin: position, size: actual)
}

func screen(for displayID: CGDirectDisplayID) -> NSScreen? {
  NSScreen.screens.first {
    ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
  }
}

final class ThroughputSink: NSObject, SCStreamOutput, @unchecked Sendable {
  let queue = DispatchQueue(label: "throughput.frames")
  private let lumaThreshold: Int
  private var previousLuma: [UInt8] = []
  private var recording = false
  private var recorded: [[String: Any]] = []
  private(set) var lastFrameNs: UInt64 = 0
  private(set) var lastMarkerPixels = 0
  private(set) var frameCount = 0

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
    let (luma, markerPixels) = Self.analyze(pixels)
    let at = machToNs(displayTime)
    let changedPixels = previousLuma.count == luma.count ? changed(luma, previousLuma) : 0
    previousLuma = luma
    lastFrameNs = at
    lastMarkerPixels = markerPixels
    frameCount += 1
    if recording {
      recorded.append(["at": at, "markerPixels": markerPixels, "changedPixels": changedPixels])
    }
  }

  private func changed(_ a: [UInt8], _ b: [UInt8]) -> Int {
    var n = 0
    for i in 0..<a.count where abs(Int(a[i]) - Int(b[i])) > lumaThreshold { n += 1 }
    return n
  }

  // Simultaneously compute downsampled luma and count pixels matching the end marker color (R=0,G=255,B=128) (2x2 stride is accurate enough with minimal overhead)
  private static func analyze(_ buffer: CVPixelBuffer) -> ([UInt8], Int) {
    CVPixelBufferLockBaseAddress(buffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(buffer) else { return ([], 0) }
    let width = CVPixelBufferGetWidth(buffer)
    let height = CVPixelBufferGetHeight(buffer)
    let stride = CVPixelBufferGetBytesPerRow(buffer)
    let bytes = base.assumingMemoryBound(to: UInt8.self)
    let outW = (width + 1) / 2
    let outH = (height + 1) / 2
    var luma = [UInt8](repeating: 0, count: outW * outH)
    var marker = 0
    var oy = 0
    var y = 0
    while y < height {
      let row = bytes + y * stride
      var ox = 0
      var x = 0
      while x < width {
        let p = row + x * 4  // BGRA
        let b = Int(p[0])
        let g = Int(p[1])
        let r = Int(p[2])
        luma[oy * outW + ox] = UInt8((r * 77 + g * 150 + b * 29) >> 8)
        // Compatible with both sRGB (0,255,128) and macOS Display P3 converted measured values (117,251,142)
        if g > 200 && (g - r) > 100 && (g - b) > 70 {
          marker += 4  // Scale 2x2 subsampling back to original pixel area
        }
        x += 2
        ox += 1
      }
      y += 2
      oy += 1
    }
    return (luma, marker)
  }

  func begin() {
    queue.sync {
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

  func snapshot() -> (lastFrameNs: UInt64, lastMarkerPixels: Int, frameCount: Int) {
    queue.sync { (lastFrameNs, lastMarkerPixels, frameCount) }
  }
}

// ASCII -> macOS US keycode map to keep CLI input independent of input method state
let asciiKeyMap: [Character: (CGKeyCode, Bool)] = [
  "a": (0, false), "b": (11, false), "c": (8, false), "d": (2, false), "e": (14, false),
  "f": (3, false), "g": (5, false), "h": (4, false), "i": (34, false), "j": (38, false),
  "k": (40, false), "l": (37, false), "m": (46, false), "n": (45, false), "o": (31, false),
  "p": (35, false), "q": (12, false), "r": (15, false), "s": (1, false), "t": (17, false),
  "u": (32, false), "v": (9, false), "w": (13, false), "x": (7, false), "y": (16, false),
  "z": (6, false),
  "A": (0, true), "B": (11, true), "C": (8, true), "D": (2, true), "E": (14, true),
  "F": (3, true), "G": (5, true), "H": (4, true), "I": (34, true), "J": (38, true),
  "K": (40, true), "L": (37, true), "M": (46, true), "N": (45, true), "O": (31, true),
  "P": (35, true), "Q": (12, true), "R": (15, true), "S": (1, true), "T": (17, true),
  "U": (32, true), "V": (9, true), "W": (13, true), "X": (7, true), "Y": (16, true),
  "Z": (6, true),
  "0": (29, false), "1": (18, false), "2": (19, false), "3": (20, false), "4": (21, false),
  "5": (23, false), "6": (22, false), "7": (26, false), "8": (28, false), "9": (25, false),
  " ": (49, false), "-": (27, false), "_": (27, true), ".": (47, false), "/": (44, false),
  "=": (24, false), ";": (41, false), ":": (41, true),
]

func postKey(_ code: CGKeyCode, shift: Bool = false) {
  let source = CGEventSource(stateID: .hidSystemState)
  let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true)
  let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false)
  // Explicitly clear modifier flags so residual Shift/Cmd state does not uppercase subsequent keys or trigger shortcuts
  let flags: CGEventFlags = shift ? .maskShift : []
  down?.flags = flags
  up?.flags = flags
  down?.post(tap: .cghidEventTap)
  up?.post(tap: .cghidEventTap)
}

func typeAscii(_ text: String) async {
  for ch in text {
    guard let (code, shift) = asciiKeyMap[ch] else {
      fail("命令包含不支持的字符：\(ch)")
    }
    postKey(code, shift: shift)
    await sleepMs(4)
  }
}

func sleepMs(_ ms: Int) async { try? await Task.sleep(nanoseconds: UInt64(ms) * 1_000_000) }

func waitQuiet(_ sink: ThroughputSink, settleMs: Int, requireZeroMarker: Bool) async {
  let deadline = nowNs() + 5_000_000_000
  while nowNs() < deadline {
    let now = nowNs()
    let snap = sink.snapshot()
    let markerOk = !requireZeroMarker || snap.lastMarkerPixels < 100
    if markerOk && now > snap.lastFrameNs && now - snap.lastFrameNs >= UInt64(settleMs) * 1_000_000 {
      return
    }
    await sleepMs(15)
  }
}

func ensureFrontmost(_ app: NSRunningApplication) async {
  if NSWorkspace.shared.frontmostApplication?.processIdentifier != app.processIdentifier {
    app.activate()
    await sleepMs(400)
  }
  guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier else {
    fail("目标应用不在最前，已停止")
  }
}

@main
struct ThroughputCapture {
  static func main() async {
    let o = parseOptions()
    guard !o.bundleId.isEmpty || o.pid != nil else { fail("缺 --bundle-id 或 --pid") }
    guard AXIsProcessTrusted() else { fail("没有辅助功能权限") }
    let found = o.pid.flatMap { NSRunningApplication(processIdentifier: $0) }
      ?? NSRunningApplication.runningApplications(withBundleIdentifier: o.bundleId).first
    guard let app = found else { fail("找不到目标进程") }
    app.activate()
    await sleepMs(400)
    let windowFrame = configureWindow(pid: app.processIdentifier, resizeTo: o.windowSize, moveTo: o.moveOrigin)

    if o.moveOnly {
      emit([
        "type": "moved",
        "window": [
          "x": windowFrame.minX, "y": windowFrame.minY,
          "width": windowFrame.width, "height": windowFrame.height,
        ],
      ])
      return
    }

    guard CGPreflightScreenCaptureAccess() else { fail("没有屏幕录制权限") }
    guard !o.command.isEmpty else { fail("缺 --command") }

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
    config.width = Int(roi.width)
    config.height = Int(roi.height)
    config.minimumFrameInterval = CMTime(value: 1, timescale: 240)
    config.pixelFormat = kCVPixelFormatType_32BGRA
    config.showsCursor = false
    config.queueDepth = 6

    let sink = ThroughputSink(lumaThreshold: o.lumaThreshold)
    let filter = SCContentFilter(display: display, excludingWindows: [])
    let stream = SCStream(filter: filter, configuration: config, delegate: nil)
    do {
      try stream.addStreamOutput(sink, type: .screen, sampleHandlerQueue: sink.queue)
      try await stream.startCapture()
    } catch { fail("启动采集失败：\(error)") }
    await sleepMs(400)
    guard sink.snapshot().frameCount > 0 else { fail("采集没有出帧") }

    emit([
      "type": "env", "refreshHz": refreshHz, "display": nsScreen?.localizedName ?? "display \(display.displayID)",
      "window": ["width": windowFrame.width, "height": windowFrame.height],
      "appVersion": Bundle(url: app.bundleURL ?? URL(fileURLWithPath: "/"))?
        .infoDictionary?["CFBundleShortVersionString"] as? String ?? "unknown",
    ])

    let total = o.warmup + o.runs
    for index in 0..<total {
      await ensureFrontmost(app)
      await typeAscii(o.clearCommand)
      postKey(36)  // Return
      await waitQuiet(sink, settleMs: o.settleMs, requireZeroMarker: true)

      await ensureFrontmost(app)
      await typeAscii(o.command)
      await sleepMs(200)

      sink.begin()
      let startedAtNs = nowNs()
      postKey(36)  // Return

      let deadline = startedAtNs + UInt64(o.timeoutMs) * 1_000_000
      var markerSeenAt: UInt64? = nil
      while nowNs() < deadline {
        let snap = sink.snapshot()
        if markerSeenAt == nil && snap.lastMarkerPixels >= o.minMarkerPixels {
          markerSeenAt = nowNs()
        }
        if let seen = markerSeenAt, nowNs() - seen >= UInt64(o.postMarkerMs) * 1_000_000 {
          break
        }
        await sleepMs(10)
      }
      let frames = sink.end()
      if index >= o.warmup {
        emit(["type": "run", "index": index - o.warmup, "startedAtNs": startedAtNs, "frames": frames])
      }
      await sleepMs(200)
    }

    try? await stream.stopCapture()
  }
}
