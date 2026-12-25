import AVFoundation
import ExpoModulesCore

/// Dictation into a draft (terminal message box, Bot chat). Recognition stays on the device: a language that has no
/// on-device model reports the module as unavailable instead of sending audio to a server.
public final class VoiceDictationModule: Module {
  @MainActor private var session: DictationSession?
  /// Whether the transcriber of iOS 26 knows a language the person speaks. Asking the system is asynchronous.
  private var transcribes = false

  public func definition() -> ModuleDefinition {
    Name("SigoVoiceDictation")
    Events("onPartial", "onDownload")

    OnCreate {
      guard #available(iOS 26.0, *) else { return }
      Task { @MainActor in
        self.transcribes = await TranscriberSession.locale(for: DictationLanguage.spoken()) != nil
      }
    }

    Function("isAvailable") { () -> Bool in
      self.transcribes || RecognizerSession.locale(for: Locale.preferredLanguages) != nil
    }

    AsyncFunction("startDictation") { () async throws in
      try await self.start()
    }

    AsyncFunction("stopDictation") { () async -> String in
      await self.stop()
    }

    AsyncFunction("cancelDictation") { () async in
      await self.cancel()
    }

    OnDestroy {
      Task { @MainActor in self.cancel() }
    }
  }

  @MainActor
  private func start() async throws {
    cancel()
    let session = makeSession()
    self.session = session
    let allowed = await withCheckedContinuation { continuation in
      AVAudioSession.sharedInstance().requestRecordPermission { continuation.resume(returning: $0) }
    }
    guard allowed else { throw DictationNotStarted("The microphone is not allowed.") }
    // Cancelled, or started anew, while the permission was asked.
    guard self.session === session else { throw DictationNotStarted("Dictation was cancelled.") }
    do {
      try await session.start()
    } catch {
      session.cancel()
      if self.session === session { self.session = nil }
      throw DictationNotStarted("Could not start recording.")
    }
  }

  @MainActor
  private func stop() async -> String {
    guard let session else { return "" }
    self.session = nil
    return await session.stop()
  }

  @MainActor
  private func cancel() {
    session?.cancel()
    session = nil
  }

  @MainActor
  private func makeSession() -> DictationSession {
    let handlers = DictationHandlers(
      onText: { [weak self] text in self?.sendEvent("onPartial", ["text": text]) },
      onDownload: { [weak self] language, fraction in
        self?.sendEvent("onDownload", ["language": language, "fraction": fraction])
      }
    )
    if #available(iOS 26.0, *), transcribes { return TranscriberSession(handlers: handlers) }
    return RecognizerSession(handlers: handlers)
  }
}

private final class DictationNotStarted: GenericException<String>, @unchecked Sendable {
  override var code: String { "ERR_DICTATION_START" }
  override var reason: String { param }
}
