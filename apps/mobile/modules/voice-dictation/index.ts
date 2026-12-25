import { requireOptionalNativeModule } from "expo";

// System dictation: iOS `SpeechAnalyzer` (`SFSpeechRecognizer` before iOS 26), Android `SpeechRecognizer`, all on the
// device only (no audio leaves it). Event payloads are external input and are validated by src/dictation/voice-dictation.ts. Null where the
// module is not built (web, tests, an app binary that predates it).

export interface VoiceDictationModule {
  /** Whether this device can recognize speech in its current language without a server. */
  isAvailable(): boolean;
  /** Asks for permission and downloads the speech model when needed, then records; rejects when refused. */
  startDictation(): Promise<void>;
  /** Stops recording and resolves with everything recognized since the start. */
  stopDictation(): Promise<string>;
  cancelDictation(): Promise<void>;
  /** `onPartial` fires with `{ text: string }`: everything recognized since the start. */
  /** `onDownload` (iOS) fires with `{ language: string, fraction: number }` while a speech model downloads. */
  addListener(
    name: "onPartial" | "onDownload",
    listener: (event: unknown) => void,
  ): { remove(): void };
}

export const VoiceDictationNative =
  requireOptionalNativeModule<VoiceDictationModule>("SigoVoiceDictation");
