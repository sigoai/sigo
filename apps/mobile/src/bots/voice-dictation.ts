import { useStore } from "@sigo/state/react";
import { requireOptionalNativeModule } from "expo";
import { useEffect, useRef, useState } from "react";

import { dictationModeStore } from "../storage/preferences-storage.ts";

// Hold-to-dictate voice input for mobile BotConversation (Decision 0053, board IOSBotChat voice=idle|recording|transcribed).
// Uses system dictation when available via an optional native module and strictly transcribes into the draft box without auto-sending.

export type VoiceDictationPhase = "idle" | "recording" | "transcribed";

export interface VoiceDictationBackend {
  /** Whether system dictation is available on this device/build. */
  isAvailable(): boolean;
  /** Begin capturing speech; partial updates may be streamed to `onPartial`. */
  start(onPartial?: (text: string) => void): Promise<void>;
  /** Stop capturing and return the finalized transcription (empty string if nothing recognized). */
  stop(): Promise<string>;
  /** Cancel an in-progress dictation without producing a transcript. */
  cancel(): Promise<void>;
}

interface NativeDictationModule {
  isAvailable?: () => boolean;
  startDictation?: () => Promise<void>;
  stopDictation?: () => Promise<string>;
  cancelDictation?: () => Promise<void>;
}

const CANCEL_DRAG_UP_PX = 56;

/**
 * Pure draft merger: inserts dictated text into the existing draft input without auto-sending.
 * Preserves any user-typed text already present in the input box.
 */
export function mergeDictatedDraft(existing: string, transcript: string): string {
  const cleanTranscript = transcript.trim();
  if (!cleanTranscript) return existing;
  const trimmedExisting = existing.trimEnd();
  if (!trimmedExisting) return cleanTranscript;
  return `${trimmedExisting} ${cleanTranscript}`;
}

/** Format recording duration (`0:04`) matching `IOSBotChat.dc.html`. */
export function formatRecordingElapsed(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
}

/** Whether vertical drag distance exceeds the swipe-up-to-cancel threshold. */
export function isVoiceCancelDrag(deltaY: number): boolean {
  return deltaY <= -CANCEL_DRAG_UP_PX;
}

/** Default native dictation backend backed by optional `SigoVoiceDictation` system speech module. */
export function createSystemVoiceDictationBackend(): VoiceDictationBackend {
  const native = requireOptionalNativeModule<NativeDictationModule>("SigoVoiceDictation");
  return {
    isAvailable: () => native?.isAvailable?.() === true,
    async start() {
      if (!native?.startDictation) {
        throw new Error("System dictation is unavailable on this device.");
      }
      await native.startDictation();
    },
    async stop() {
      if (!native?.stopDictation) return "";
      return (await native.stopDictation()) ?? "";
    },
    async cancel() {
      await native?.cancelDictation?.();
    },
  };
}

export interface VoiceDictationState {
  readonly phase: VoiceDictationPhase;
  readonly elapsedSeconds: number;
  readonly canceling: boolean;
  readonly notice: string | null;
  readonly available: boolean;
  readonly pressIn: () => Promise<void>;
  readonly moveDragY: (deltaY: number) => void;
  readonly release: () => Promise<void>;
  readonly cancel: () => Promise<void>;
  readonly clearTranscribedHint: () => void;
}

/**
 * React hook driving press-and-hold dictation for `BotChatScreen`.
 * Guarantees transcribed text is written ONLY via `onTranscript` (into the draft input) and NEVER auto-sent.
 */
export function useVoiceDictation({
  onTranscript,
  backend,
}: {
  readonly onTranscript: (transcript: string) => void;
  readonly backend?: VoiceDictationBackend | undefined;
}): VoiceDictationState {
  const dictationMode = useStore(dictationModeStore, (value) => value);
  const [defaultBackend] = useState<VoiceDictationBackend>(() =>
    createSystemVoiceDictationBackend(),
  );
  const activeBackend = backend ?? defaultBackend;
  const [phase, setPhase] = useState<VoiceDictationPhase>("idle");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [canceling, setCanceling] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const recordingRef = useRef(false);
  const cancelingRef = useRef(false);
  const partialRef = useRef("");

  useEffect(() => {
    if (phase !== "recording") return;
    const timer = setInterval(() => {
      setElapsedSeconds((current) => current + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [phase]);

  async function pressIn() {
    if (recordingRef.current) return;
    setNotice(null);
    partialRef.current = "";
    cancelingRef.current = false;
    setCanceling(false);
    setElapsedSeconds(0);
    const engine = activeBackend;
    if (dictationMode === "off") {
      setPhase("idle");
      setNotice("Dictation is off. Turn it on in Settings > Input > Dictation.");
      return;
    }
    if (dictationMode === "keyboard") {
      setPhase("idle");
      setNotice(
        "Dictation is set to system keyboard. Use the keyboard microphone, or switch to on-device in Settings.",
      );
      return;
    }
    if (!engine.isAvailable()) {
      setPhase("idle");
      setNotice(
        "System dictation is unavailable on this device. Use the keyboard microphone instead.",
      );
      return;
    }
    recordingRef.current = true;
    setPhase("recording");
    try {
      await engine.start((partial) => {
        partialRef.current = partial;
      });
    } catch {
      recordingRef.current = false;
      setPhase("idle");
      setNotice("Could not start system dictation. Check microphone permissions.");
    }
  }

  function moveDragY(deltaY: number) {
    if (!recordingRef.current) return;
    const nextCancel = isVoiceCancelDrag(deltaY);
    cancelingRef.current = nextCancel;
    setCanceling(nextCancel);
  }

  async function cancel() {
    if (!recordingRef.current) return;
    recordingRef.current = false;
    cancelingRef.current = false;
    setCanceling(false);
    setPhase("idle");
    setElapsedSeconds(0);
    await activeBackend.cancel().catch(() => undefined);
  }

  async function release() {
    if (!recordingRef.current) return;
    const shouldCancel = cancelingRef.current;
    recordingRef.current = false;
    cancelingRef.current = false;
    setCanceling(false);
    if (shouldCancel) {
      setPhase("idle");
      setElapsedSeconds(0);
      await activeBackend.cancel().catch(() => undefined);
      return;
    }
    try {
      const finalized = (await activeBackend.stop()) || partialRef.current;
      const clean = finalized.trim();
      if (clean.length > 0) {
        onTranscript(clean);
        setPhase("transcribed");
      } else {
        setPhase("idle");
        setNotice("No speech detected.");
      }
    } catch {
      setPhase("idle");
      setNotice("Dictation failed. Try again.");
    }
  }

  return {
    phase,
    elapsedSeconds,
    canceling,
    notice,
    available: dictationMode === "on_device" && activeBackend.isAvailable(),
    pressIn,
    moveDragY,
    release,
    cancel,
    clearTranscribedHint: () => {
      setPhase((current) => (current === "transcribed" ? "idle" : current));
      setNotice(null);
    },
  };
}
