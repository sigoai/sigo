import Speech

/// Before iOS 26: the recognizer of the system, for languages whose model the phone already has.
@MainActor
final class RecognizerSession: DictationSession {
  private let handlers: DictationHandlers
  private let microphone = DictationMicrophone()
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?
  /// Text of finished segments; the recognizer starts a new transcription after a pause.
  private var settled = ""
  private var latest = ""
  private var ended = false
  private var waiting: CheckedContinuation<Void, Never>?

  init(handlers: DictationHandlers) {
    self.handlers = handlers
  }

  nonisolated static func locale(for spoken: [String]) -> Locale? {
    DictationLanguage.match(spoken, in: Array(SFSpeechRecognizer.supportedLocales())) {
      SFSpeechRecognizer(locale: $0)?.supportsOnDeviceRecognition == true
    }
  }

  func start() async throws {
    let allowed = await withCheckedContinuation { continuation in
      SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0 == .authorized) }
    }
    guard allowed, !ended, let locale = Self.locale(for: DictationLanguage.spoken()),
      let recognizer = SFSpeechRecognizer(locale: locale)
    else { throw DictationUnavailable() }
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.shouldReportPartialResults = true
    request.requiresOnDeviceRecognition = true
    request.addsPunctuation = true
    self.request = request
    try microphone.start { _ in { request.append($0) } }
    task = recognizer.recognitionTask(with: request) { [weak self] result, error in
      Task { @MainActor [weak self] in
        guard let self, !self.ended else { return }
        if let result { self.receive(result) }
        if error != nil || result?.isFinal == true { self.end() }
      }
    }
  }

  func stop() async -> String {
    microphone.stop()
    request?.endAudio()
    if !ended {
      // The recognizer normally delivers its final result at once; never keep the caller waiting on it.
      let deadline = Task { [weak self] in
        try await Task.sleep(nanoseconds: 1_500_000_000)
        self?.end()
      }
      await withCheckedContinuation { waiting = $0 }
      deadline.cancel()
    }
    return text
  }

  func cancel() {
    end()
  }

  private var text: String {
    [settled, latest].filter { !$0.isEmpty }.joined(separator: " ")
  }

  private func receive(_ result: SFSpeechRecognitionResult) {
    latest = result.bestTranscription.formattedString
    if result.speechRecognitionMetadata != nil, !result.isFinal {
      settled = text
      latest = ""
    }
    handlers.onText(text)
  }

  private func end() {
    guard !ended else { return }
    ended = true
    microphone.stop()
    task?.cancel()
    waiting?.resume()
    waiting = nil
  }
}
