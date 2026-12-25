import AVFoundation

/// One recording: from the tap on Dictate until its text is handed over or it is cancelled.
@MainActor
protocol DictationSession: AnyObject {
  /// Returns once the microphone is open.
  func start() async throws
  /// Closes the microphone and returns what was said.
  func stop() async -> String
  func cancel()
}

struct DictationHandlers {
  let onText: @MainActor (String) -> Void
  /// The speech model of this language is on its way; `fraction` runs from 0 to 1.
  let onDownload: @MainActor (_ language: String, _ fraction: Double) -> Void
}

struct DictationUnavailable: Error {}

/// The microphone while dictating. Other audio is turned down meanwhile.
@MainActor
final class DictationMicrophone {
  private let engine = AVAudioEngine()
  private var open = false

  /// `prepare` gets the format of the microphone and returns what takes its buffers, on the audio thread.
  func start(_ prepare: (AVAudioFormat) throws -> (AVAudioPCMBuffer) -> Void) throws {
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.record, mode: .measurement, options: .duckOthers)
    try session.setActive(true, options: .notifyOthersOnDeactivation)
    open = true
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    // No usable input (a call holds the microphone): installing a tap would raise an Objective-C exception.
    guard format.sampleRate > 0, format.channelCount > 0 else { throw DictationUnavailable() }
    let receive = try prepare(format)
    input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in receive(buffer) }
    engine.prepare()
    try engine.start()
  }

  func stop() {
    guard open else { return }
    open = false
    if engine.isRunning { engine.stop() }
    engine.inputNode.removeTap(onBus: 0)
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }
}
