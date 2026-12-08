// Desktop-independent window ScreenCaptureKit helper for SIGO-458.
// Captures a target Electron window's ROI via `SCContentFilter(desktopIndependentWindow:)` at native display refresh rate
// without activating the window or stealing macOS frontmost focus, using the same `mach_absolute_time` clock and luma delta
// rules as `tooling/bench/key-to-pixel/capture.swift`.

import AppKit
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ScreenCaptureKit

struct WindowCaptureOptions {
  var pid: pid_t = 0
  var roi = CGRect(x: 40, y: 60, width: 400, height: 300)
  var lumaThreshold = 32
}

func failOut(_ message: String) -> Never {
  FileHandle.standardError.write(Data("window-k2p: \(message)\n".utf8))
  exit(1)
}

func parseWindowCaptureOptions() -> WindowCaptureOptions {
  var o = WindowCaptureOptions()
  var it = CommandLine.arguments.dropFirst().makeIterator()
  func nextVal(_ flag: String) -> String {
    guard let v = it.next() else { failOut("Missing value for \(flag)") }
    return v
  }
  while let arg = it.next() {
    switch arg {
    case "--pid":
      guard let p = Int32(nextVal(arg)), p > 0 else { failOut("Invalid --pid") }
      o.pid = p
    case "--roi":
      let parts = nextVal(arg).split(separator: ",").compactMap { Double($0) }
      guard parts.count == 4 else { failOut("Expected --roi x,y,w,h") }
      o.roi = CGRect(x: parts[0], y: parts[1], width: parts[2], height: parts[3])
    case "--luma-threshold":
      guard let t = Int(nextVal(arg)), t > 0 else { failOut("Invalid --luma-threshold") }
      o.lumaThreshold = t
    default:
      failOut("Unknown argument \(arg)")
    }
  }
  if o.pid <= 0 { failOut("--pid is required") }
  return o
}

func emitLine(_ obj: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]) else {
    failOut("JSON serialization failed")
  }
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data([10]))
}

let machTimebase: mach_timebase_info_data_t = {
  var t = mach_timebase_info_data_t()
  mach_timebase_info(&t)
  return t
}()

func machToNs(_ ticks: UInt64) -> UInt64 {
  let d = UInt64(machTimebase.denom)
  let n = UInt64(machTimebase.numer)
  return (ticks / d) * n + ((ticks % d) * n) / d
}

func nowNs() -> UInt64 {
  machToNs(mach_absolute_time())
}

func findScreen(for displayID: CGDirectDisplayID) -> NSScreen? {
  NSScreen.screens.first {
    ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
  }
}

final class WindowFrameSink: NSObject, SCStreamOutput, @unchecked Sendable {
  let queue = DispatchQueue(label: "wb94.window-k2p.frames")
  private let lumaThreshold: Int
  private var current: [UInt8] = []
  private var baseline: [UInt8] = []
  private var recording = false
  private var recorded: [[String: Any]] = []
  private(set) var lastFrameNs: UInt64 = 0
  private(set) var lastChangeNs: UInt64 = 0
  private(set) var frameCount = 0
  private(set) var changeCount = 0

  init(lumaThreshold: Int) {
    self.lumaThreshold = lumaThreshold
  }

  func stream(
    _ stream: SCStream,
    didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
    of type: SCStreamOutputType
  ) {
    guard type == .screen,
      let attachments = CMSampleBufferGetSampleAttachmentsArray(
        sampleBuffer,
        createIfNecessary: false
      ) as? [[SCStreamFrameInfo: Any]],
      let info = attachments.first,
      let statusRaw = info[.status] as? Int,
      SCFrameStatus(rawValue: statusRaw) == .complete,
      let displayTime = info[.displayTime] as? UInt64,
      let pixels = CMSampleBufferGetImageBuffer(sampleBuffer)
    else { return }

    let luma = Self.extractLuma(of: pixels)
    let at = machToNs(displayTime)
    let roiChanged = current.isEmpty || diffPixels(luma, current) > 0
    current = luma
    lastFrameNs = at
    frameCount += 1
    if roiChanged {
      lastChangeNs = at
      changeCount += 1
    }
    if recording {
      recorded.append(["at": at, "changedPixels": diffPixels(luma, baseline)])
    }
  }

  private func diffPixels(_ a: [UInt8], _ b: [UInt8]) -> Int {
    guard a.count == b.count else { return a.count }
    var count = 0
    for i in 0..<a.count where abs(Int(a[i]) - Int(b[i])) > lumaThreshold {
      count += 1
    }
    return count
  }

  private static func extractLuma(of buffer: CVPixelBuffer) -> [UInt8] {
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
        let p = row + x * 4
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

func sleepMs(_ ms: Int) async {
  try? await Task.sleep(nanoseconds: UInt64(max(1, ms)) * 1_000_000)
}

func waitQuiet(_ sink: WindowFrameSink, settleMs: Int, since: UInt64) async {
  let deadline = nowNs() + 3_000_000_000
  while nowNs() < deadline {
    let now = nowNs()
    let last = max(sink.snapshot().lastChangeNs, since)
    if now > last && now - last >= UInt64(settleMs) * 1_000_000 {
      return
    }
    await sleepMs(8)
  }
}

@available(macOS 14.0, *)
@main
struct WindowK2PCapture {
  static func main() async {
    let opts = parseWindowCaptureOptions()
    _ = NSApplication.shared
    guard CGPreflightScreenCaptureAccess() else {
      failOut("Missing macOS Screen Recording permission.")
    }

    let content: SCShareableContent
    do {
      content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    } catch {
      failOut("SCShareableContent failed: \(error)")
    }

    let candidateWindows = content.windows.filter {
      $0.owningApplication?.processID == opts.pid && $0.isOnScreen && $0.frame.width >= 400 && $0.frame.height >= 300
    }
    guard let window = candidateWindows.max(by: { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }) else {
      failOut("No on-screen window >= 400x300 found for PID \(opts.pid)")
    }

    let center = CGPoint(x: window.frame.midX, y: window.frame.midY)
    let display =
      content.displays.first(where: { $0.frame.contains(center) })
      ?? content.displays.first(where: { $0.frame.intersects(window.frame) })
    guard let display else {
      failOut("Could not resolve SCDisplay for window \(window.windowID)")
    }

    let nsScreen = findScreen(for: display.displayID)
    let refreshHz =
      nsScreen?.maximumFramesPerSecond
      ?? Int(CGDisplayCopyDisplayMode(display.displayID)?.refreshRate ?? 60)
    let displayName = nsScreen?.localizedName ?? "Display \(display.displayID)"

    let bounds = CGRect(origin: .zero, size: window.frame.size)
    let clamped = opts.roi.intersection(bounds)
    guard !clamped.isNull && clamped.width >= 32 && clamped.height >= 32 else {
      failOut("ROI \(opts.roi) lies outside window bounds \(bounds)")
    }

    let config = SCStreamConfiguration()
    config.sourceRect = clamped
    config.width = Int(clamped.width)
    config.height = Int(clamped.height)
    config.minimumFrameInterval = CMTime(value: 1, timescale: 240)
    config.pixelFormat = kCVPixelFormatType_32BGRA
    config.showsCursor = false
    config.capturesAudio = false
    config.ignoreShadowsSingleWindow = true
    config.queueDepth = 6

    let sink = WindowFrameSink(lumaThreshold: opts.lumaThreshold)
    let filter = SCContentFilter(desktopIndependentWindow: window)
    let stream = SCStream(filter: filter, configuration: config, delegate: nil)

    do {
      try stream.addStreamOutput(sink, type: .screen, sampleHandlerQueue: sink.queue)
      try await stream.startCapture()
    } catch {
      failOut("Failed to start SCStream: \(error)")
    }

    let startDeadline = nowNs() + 2_000_000_000
    while sink.snapshot().frameCount == 0 && nowNs() < startDeadline {
      await sleepMs(15)
    }
    if sink.snapshot().frameCount == 0 {
      try? await stream.stopCapture()
      failOut("SCStream produced 0 frames within 2s.")
    }

    emitLine([
      "type": "env",
      "refreshHz": max(30, refreshHz),
      "display": displayName,
      "window": [
        "width": Int(window.frame.width),
        "height": Int(window.frame.height),
      ],
    ])

    while let rawLine = readLine() {
      let parts = rawLine.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: " ")
      guard let cmd = parts.first else { continue }
      switch cmd {
      case "quiet":
        let settleMs = parts.count > 1 ? (Int(parts[1]) ?? 120) : 120
        let sinceNs = parts.count > 2 ? (UInt64(parts[2]) ?? 0) : 0
        await waitQuiet(sink, settleMs: settleMs, since: sinceNs)
        emitLine(["type": "quiet", "nowNs": nowNs()])
      case "begin":
        sink.begin()
        let keyDownAt = nowNs()
        emitLine([
          "type": "begun",
          "keyDownAt": keyDownAt,
          "changeCount": sink.snapshot().changeCount,
        ])
      case "end":
        let frames = sink.end()
        emitLine([
          "type": "ended",
          "frames": frames,
          "changeCount": sink.snapshot().changeCount,
        ])
      case "wait_change":
        let before = parts.count > 1 ? (Int(parts[1]) ?? 0) : 0
        let timeoutMs = parts.count > 2 ? (Int(parts[2]) ?? 450) : 450
        let deadline = nowNs() + UInt64(timeoutMs) * 1_000_000
        while nowNs() < deadline && sink.snapshot().changeCount <= before {
          await sleepMs(8)
        }
        emitLine(["type": "changed", "nowNs": nowNs()])
      case "stop":
        try? await stream.stopCapture()
        emitLine(["type": "stopped"])
        return
      default:
        failOut("Unknown command: \(cmd)")
      }
    }

    try? await stream.stopCapture()
  }
}
