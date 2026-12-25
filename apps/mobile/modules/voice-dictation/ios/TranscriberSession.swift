import AVFoundation
import Speech

/// From iOS 26: the on-device transcriber of the system. It needs the microphone permission only, and a language whose
/// model is not on the phone yet is downloaded first.
@available(iOS 26.0, *)
@MainActor
final class TranscriberSession: DictationSession {
  private let handlers: DictationHandlers
  private let microphone = DictationMicrophone()
  private var analyzer: SpeechAnalyzer?
  private var input: AsyncStream<AnalyzerInput>.Continuation?
  private var results: Task<Void, Never>?
  private var download: Progress?
  private var cancelled = false
  private var settled = ""
  private var latest = ""

  init(handlers: DictationHandlers) {
    self.handlers = handlers
  }

  nonisolated static func locale(for spoken: [String]) async -> Locale? {
    DictationLanguage.match(spoken, in: await DictationTranscriber.supportedLocales)
  }

  func start() async throws {
    guard let locale = await Self.locale(for: DictationLanguage.spoken()) else { throw DictationUnavailable() }
    let transcriber = DictationTranscriber(locale: locale, preset: .progressiveLongDictation)
    try await install(transcriber, locale: locale)
    try proceed()
    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
      throw DictationUnavailable()
    }
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    try await analyzer.prepareToAnalyze(in: format)
    let (stream, input) = AsyncStream.makeStream(of: AnalyzerInput.self)
    try await analyzer.start(inputSequence: stream)
    self.analyzer = analyzer
    self.input = input
    do {
      try proceed()
      try microphone.start { natural in
        let convert = try Self.converter(from: natural, to: format)
        return { buffer in
          if let converted = convert(buffer) { input.yield(AnalyzerInput(buffer: converted)) }
        }
      }
    } catch {
      cancel()
      throw error
    }
    results = Task { [weak self] in
      do {
        for try await result in transcriber.results {
          self?.receive(String(result.text.characters), final: result.isFinal)
        }
      } catch {
        // What was recognized so far stays; stopping hands it over.
      }
    }
  }

  func stop() async -> String {
    microphone.stop()
    input?.finish()
    // The last words normally settle at once; never keep the caller waiting on them.
    let deadline = Task { [analyzer] in
      try await Task.sleep(for: .milliseconds(1500))
      await analyzer?.cancelAndFinishNow()
    }
    try? await analyzer?.finalizeAndFinishThroughEndOfInput()
    await results?.value
    deadline.cancel()
    return text
  }

  func cancel() {
    cancelled = true
    download?.cancel()
    microphone.stop()
    input?.finish()
    results?.cancel()
    Task { [analyzer] in await analyzer?.cancelAndFinishNow() }
  }

  /// Results carry the spaces their language needs.
  private var text: String { settled + latest }

  private func receive(_ words: String, final: Bool) {
    guard !cancelled else { return }
    latest = final ? "" : words
    if final { settled += words }
    handlers.onText(text)
  }

  private func proceed() throws {
    if cancelled { throw CancellationError() }
  }

  private func install(_ transcriber: DictationTranscriber, locale: Locale) async throws {
    // An app may hold a few languages only; the one spoken now matters.
    let reserved = await AssetInventory.reservedLocales
    if reserved.count >= AssetInventory.maximumReservedLocales,
      !reserved.contains(where: { $0.identifier(.bcp47) == locale.identifier(.bcp47) }),
      let oldest = reserved.first
    {
      await AssetInventory.release(reservedLocale: oldest)
    }
    guard let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) else { return }
    try proceed()
    let language = Locale(identifier: "en").localizedString(forIdentifier: locale.identifier) ?? locale.identifier
    let handlers = self.handlers
    download = request.progress
    let observation = request.progress.observe(\.fractionCompleted, options: .initial) { progress, _ in
      let fraction = progress.fractionCompleted
      Task { @MainActor in handlers.onDownload(language, fraction) }
    }
    defer {
      observation.invalidate()
      download = nil
    }
    try await request.downloadAndInstall()
  }

  private nonisolated static func converter(from natural: AVAudioFormat, to format: AVAudioFormat) throws
    -> (AVAudioPCMBuffer) -> AVAudioPCMBuffer?
  {
    guard let converter = AVAudioConverter(from: natural, to: format) else { throw DictationUnavailable() }
    // Buffers follow each other without a gap, so no lead-in is wanted.
    converter.primeMethod = .none
    return { buffer in
      let capacity = AVAudioFrameCount(
        (Double(buffer.frameLength) * format.sampleRate / natural.sampleRate).rounded(.up)) + 1
      guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
      var taken = false
      let status = converter.convert(to: converted, error: nil) { _, state in
        state.pointee = taken ? .noDataNow : .haveData
        defer { taken = true }
        return taken ? nil : buffer
      }
      return status == .error || converted.frameLength == 0 ? nil : converted
    }
  }
}
