// Captures only a single explicitly specified window. Only queries existing permissions; no window activation, key injection, or permission prompts.
import CoreGraphics
import AppKit
import Accelerate
import ApplicationServices
import Carbon
import zlib
import CoreMedia
import Foundation
import ScreenCaptureKit

let outputLock = NSLock()

func emit(_ event: [String: Any]) {
  outputLock.lock()
  defer { outputLock.unlock() }
  do {
    let data = try JSONSerialization.data(withJSONObject: event.merging(["version": 1]) { old, _ in old })
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([10]))
  } catch { exit(2) }
}

func secondsClock(_ ticks: UInt64) -> String {
  var base = mach_timebase_info_data_t()
  mach_timebase_info(&base)
  // Split quotient and remainder to avoid multiplication overflow after long system uptime.
  let d = UInt64(base.denom), n = UInt64(base.numer)
  return String(ticks / d * n + ticks % d * n / d)
}

func statusName(_ raw: Int) -> String {
  switch SCFrameStatus(rawValue: raw) {
  case .complete: return "complete"
  case .idle: return "idle"
  case .blank: return "blank"
  case .suspended: return "suspended"
  case .started: return "started"
  case .stopped: return "stopped"
  default: return "unknown"
  }
}

// Unfiltered RGBA + fast lossless compression. Encode per frame in parallel so PNG filtering does not block the 120 Hz capture queue.
func integer(_ value: UInt32) -> Data {
  var big = value.bigEndian
  return withUnsafeBytes(of: &big) { Data($0) }
}

func chunk(_ name: String, _ data: Data) -> Data {
  var payload = Data(name.utf8)
  payload.append(data)
  let checksum = payload.withUnsafeBytes { crc32(0, $0.bindMemory(to: UInt8.self).baseAddress, UInt32($0.count)) }
  return integer(UInt32(data.count)) + payload + integer(UInt32(checksum))
}

func png(_ bgra: Data, width: Int, height: Int, stride: Int) throws -> Data {
  let row = width * 4 + 1
  var rgba = Data(count: row * height)
  let result = rgba.withUnsafeMutableBytes { output in bgra.withUnsafeBytes { input in
    var source = vImage_Buffer(data: UnsafeMutableRawPointer(mutating: input.baseAddress!), height: UInt(height), width: UInt(width), rowBytes: stride)
    var destination = vImage_Buffer(data: output.baseAddress!.advanced(by: 1), height: UInt(height), width: UInt(width), rowBytes: row)
    return vImagePermuteChannels_ARGB8888(&source, &destination, [2,1,0,3], vImage_Flags(kvImageNoFlags))
  }}
  guard result == kvImageNoError else { throw NSError(domain: "vImage", code: Int(result)) }
  var size = compressBound(UInt(rgba.count))
  var packed = Data(count: Int(size))
  let code = packed.withUnsafeMutableBytes { out in rgba.withUnsafeBytes { src in
    compress2(out.bindMemory(to: UInt8.self).baseAddress, &size, src.bindMemory(to: UInt8.self).baseAddress, UInt(src.count), Z_BEST_SPEED)
  }}
  guard code == Z_OK else { throw NSError(domain: "zlib", code: Int(code)) }
  packed.count = Int(size)
  let header = integer(UInt32(width)) + integer(UInt32(height)) + Data([8,6,0,0,0])
  return Data([137,80,78,71,13,10,26,10]) + chunk("IHDR",header) + chunk("IDAT",packed) + chunk("IEND",Data())
}

final class Sink: NSObject, SCStreamOutput, SCStreamDelegate {
  let queue = DispatchQueue(label: "sigo.window.capture")
  let writer = DispatchQueue(label: "sigo.window.png", attributes: .concurrent)
  let writing = DispatchGroup()
  let slots = DispatchSemaphore(value: 8)
  let directory: URL
  var sequence = 0
  init(directory: URL) { self.directory = directory }
  func stream(_ stream: SCStream, didStopWithError error: Error) {
    emit(["type": "error", "message": error.localizedDescription])
  }
  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen else { return }
    sequence += 1
    let attrs = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first
    let status = (attrs?[.status] as? NSNumber)?.intValue ?? -1
    let sequence = self.sequence
    var event: [String: Any] = ["type": "frame", "sequence": sequence,
      "status": statusName(status), "callbackNs": secondsClock(mach_absolute_time())]
    if let ticks = attrs?[.displayTime] as? NSNumber {
      event["displayNs"] = secondsClock(ticks.uint64Value)
    }
    if let scale = attrs?[.scaleFactor] as? NSNumber { event["scaleFactor"] = scale }
    guard status == SCFrameStatus.complete.rawValue, CMSampleBufferIsValid(sample),
          let pixels = CMSampleBufferGetImageBuffer(sample) else { emit(event); return }
    guard slots.wait(timeout: .now()) == .success else {
      event["discarded"] = true
      emit(event)
      return
    }
    let width = CVPixelBufferGetWidth(pixels), height = CVPixelBufferGetHeight(pixels)
    let stride = CVPixelBufferGetBytesPerRow(pixels)
    CVPixelBufferLockBaseAddress(pixels, .readOnly)
    let data = Data(bytes: CVPixelBufferGetBaseAddress(pixels)!, count: stride * height)
    CVPixelBufferUnlockBaseAddress(pixels, .readOnly)
    let filename = "frame-\(sequence).png"
    event["file"] = filename
    event["width"] = width
    event["height"] = height
    emit(event)
    writer.async(group: writing) {
      defer { self.slots.signal() }
      do {
        try png(data, width: width, height: height, stride: stride)
          .write(to: self.directory.appendingPathComponent(filename))
      } catch { emit(["type": "error", "message": error.localizedDescription]) }
    }
  }
}

@available(macOS 14.0, *)
@main struct Capture {
  static func preflight(screenCapture: Bool) {
    _ = NSApplication.shared
    let screenNumber = NSDeviceDescriptionKey("NSScreenNumber")
    let displays: [[String: Any]] = NSScreen.screens.compactMap { screen in
      guard let id = (screen.deviceDescription[screenNumber] as? NSNumber)?.uint32Value else {
        return nil
      }
      let refresh = CGDisplayCopyDisplayMode(id)?.refreshRate ?? 0
      return [
        "id": id, "name": screen.localizedName,
        "width": Int(screen.frame.width), "height": Int(screen.frame.height),
        "scale": screen.backingScaleFactor,
        "refreshHz": refresh > 0 ? refresh as Any : NSNull(),
        "maximumFramesPerSecond": screen.maximumFramesPerSecond,
      ]
    }
    let sources = TISCreateInputSourceList(nil, false).takeRetainedValue() as NSArray
    let chineseInputSources = sources.compactMap { item -> String? in
      // Elements of TISCreateInputSourceList are all TISInputSource.
      let source = item as! TISInputSource
      guard let category = TISGetInputSourceProperty(source, kTISPropertyInputSourceType),
        let languages = TISGetInputSourceProperty(source, kTISPropertyInputSourceLanguages),
        let identifier = TISGetInputSourceProperty(source, kTISPropertyInputSourceID) else { return nil }
      let type = Unmanaged<CFString>.fromOpaque(category).takeUnretainedValue() as String
      let codes = Unmanaged<CFArray>.fromOpaque(languages).takeUnretainedValue() as? [String] ?? []
      guard type == kTISTypeKeyboardInputMode as String ||
        type == kTISTypeKeyboardInputMethodWithoutModes as String,
        codes.contains(where: { $0 == "zh" || $0.hasPrefix("zh-") }) else { return nil }
      return Unmanaged<CFString>.fromOpaque(identifier).takeUnretainedValue() as String
    }
    emit([
      "type": "preflight", "screenCapture": screenCapture, "requestedPermission": false,
      "accessibility": AXIsProcessTrusted(), "postEvents": CGPreflightPostEventAccess(),
      "displays": displays, "chineseInputSources": chineseInputSources,
    ])
  }

  static func main() async throws {
    let args = Array(CommandLine.arguments.dropFirst())
    let allowed = CGPreflightScreenCaptureAccess()
    if args == ["--preflight"] {
      preflight(screenCapture: allowed)
      return
    }
    emit(["type": "preflight", "screenCapture": allowed, "requestedPermission": false])
    // List on-screen windows of a process (browser windows lack Electron-style native window ID APIs, so match by title).
    if allowed, args.count == 2, args[0] == "--windows", let pid = Int32(args[1]), pid > 0 {
      _ = NSApplication.shared
      let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
      for window in content.windows where window.owningApplication?.processID == pid {
        emit(["type": "window", "windowID": window.windowID, "title": window.title ?? "",
          "x": window.frame.minX, "y": window.frame.minY,
          "width": window.frame.width, "height": window.frame.height])
      }
      return
    }
    // Optional 5th arg `--srgb`: output in sRGB (web content is already sRGB; avoids display color gamut conversion affecting per-pixel color marker comparisons).
    let srgb = args.count == 5 && args[4] == "--srgb"
    guard allowed, args.count == 4 || srgb, args[0] == "--capture", let pid = Int32(args[1]), pid > 0,
      let id = UInt32(args[2]), id > 0 else { exit(2) }
    // Explicitly establish AppKit's WindowServer connection in this CLI process.
    _ = NSApplication.shared
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    guard let window = content.windows.first(where: {
      $0.windowID == id && $0.owningApplication?.processID == pid && $0.isOnScreen
    }), let display = content.displays.first(where: { $0.frame.contains(window.frame) }) else {
      emit(["type": "error", "message": "窗口必须属于指定 PID 且完整位于单个显示器上"])
      exit(2)
    }
    let config = SCStreamConfiguration()
    config.width = Int(window.frame.width)
    config.height = Int(window.frame.height)
    config.pixelFormat = kCVPixelFormatType_32BGRA
    if srgb { config.colorSpaceName = CGColorSpace.sRGB }
    config.minimumFrameInterval = CMTime(value: 1, timescale: 120)
    config.queueDepth = 4
    config.showsCursor = false
    config.capturesAudio = false
    config.ignoreShadowsSingleWindow = true
    let sink = Sink(directory: URL(fileURLWithPath: args[3], isDirectory: true))
    let filter = SCContentFilter(desktopIndependentWindow: window)
    let stream = SCStream(filter: filter, configuration: config, delegate: sink)
    emit(["type": "config", "pid": pid, "windowID": id, "displayID": display.displayID,
      "width": config.width, "height": config.height, "scale": filter.pointPixelScale,
      "x": window.frame.minX, "y": window.frame.minY])
    try stream.addStreamOutput(sink, type: .screen, sampleHandlerQueue: sink.queue)
    try await stream.startCapture()
    DispatchQueue.global().asyncAfter(deadline: .now() + 180) { exit(2) }
    await Task.detached {
      while let line = readLine() {
        if line == "stop" { break }
        emit(["type": "clock", "id": line, "machNs": secondsClock(mach_absolute_time())])
      }
    }.value
    try await stream.stopCapture()
    sink.queue.sync {}
    sink.writing.wait()
    emit(["type": "stopped"])
  }
}
