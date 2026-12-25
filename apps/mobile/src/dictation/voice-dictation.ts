import { useStore } from "@sigo/state/react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { z } from "zod";

import { VoiceDictationNative } from "../../modules/voice-dictation/index.ts";
import { dictationModeStore } from "../storage/preferences-storage.ts";

// Dictation into a draft: held in a Bot chat (Decision 0053, board IOSBotChat voice=idle|recording|transcribed), tapped
// on and off in the terminal message box (Decision 0200). Recognition is on the device (`modules/voice-dictation`) and
// only ever writes into the draft; it never sends.

const partialEvent = z.object({ text: z.string() });
const downloadEvent = z.object({ language: z.string(), fraction: z.number().min(0).max(1) });

/** The speech model of a language on its way to this device. */
export interface SpeechDownload {
  readonly language: string;
  readonly percent: number;
}

export type VoiceDictationPhase = "idle" | "recording" | "transcribed";

export interface VoiceDictationBackend {
  /** Whether system dictation is available on this device/build. */
  isAvailable(): boolean;
  /** Begin capturing speech; `onDownload` reports a speech model that has to arrive first. */
  start(
    onPartial?: (text: string) => void,
    onDownload?: (download: SpeechDownload) => void,
  ): Promise<void>;
  /** Stop capturing and return the finalized transcription (empty string if nothing recognized). */
  stop(): Promise<string>;
  /** Cancel an in-progress dictation without producing a transcript. */
  cancel(): Promise<void>;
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

/** Native backend (`modules/voice-dictation`); unavailable where the module is not built. */
export function createSystemVoiceDictationBackend(
  native: typeof VoiceDictationNative = VoiceDictationNative,
): VoiceDictationBackend {
  let listeners: readonly { remove(): void }[] = [];
  function stopListening() {
    for (const listener of listeners) listener.remove();
    listeners = [];
  }
  return {
    isAvailable: () => native?.isAvailable() === true,
    async start(onPartial, onDownload) {
      if (!native) throw new Error("System dictation is unavailable on this device.");
      stopListening();
      listeners = [
        native.addListener("onPartial", (event) => {
          const parsed = partialEvent.safeParse(event);
          if (parsed.success) onPartial?.(parsed.data.text);
        }),
        native.addListener("onDownload", (event) => {
          const parsed = downloadEvent.safeParse(event);
          if (!parsed.success) return;
          const { language, fraction } = parsed.data;
          onDownload?.({ language, percent: Math.floor(fraction * 100) });
        }),
      ];
      try {
        await native.startDictation();
      } catch (error) {
        stopListening();
        throw error;
      }
    },
    async stop() {
      try {
        return (await native?.stopDictation()) ?? "";
      } finally {
        stopListening();
      }
    },
    async cancel() {
      stopListening();
      await native?.cancelDictation();
    },
  };
}

/** Whether this build can dictate on the device; the Dictation setting has nothing to control otherwise. */
export function systemDictationAvailable(): boolean {
  return createSystemVoiceDictationBackend().isAvailable();
}

export interface VoiceDictationState {
  readonly phase: VoiceDictationPhase;
  readonly elapsedSeconds: number;
  readonly canceling: boolean;
  readonly notice: string | null;
  /** The microphone is open: permission is settled and the recognizer has started. */
  readonly listening: boolean;
  /** A speech model is downloading before the microphone opens. */
  readonly download: SpeechDownload | undefined;
  /** What has been recognized so far in this recording; empty when not recording. */
  readonly partial: string;
  /** Whether hold-to-talk can record now; the mic button is drawn only when it can. */
  readonly available: boolean;
  readonly pressIn: () => Promise<void>;
  readonly moveDragY: (deltaY: number) => void;
  readonly release: () => Promise<void>;
  readonly cancel: () => Promise<void>;
  readonly clearTranscribedHint: () => void;
}

/**
 * React hook driving dictation: `pressIn` starts and `release` ends a recording, held or tapped.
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
  const available = dictationMode === "on_device" && activeBackend.isAvailable();
  const [phase, setPhase] = useState<VoiceDictationPhase>("idle");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [canceling, setCanceling] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const recordingRef = useRef(false);
  const cancelingRef = useRef(false);
  const partialRef = useRef("");
  const [partial, setPartial] = useState("");
  const [listening, setListening] = useState(false);
  const [download, setDownload] = useState<SpeechDownload>();
  /** The recording a late `start` belongs to: stopping while permission is asked must not leave the microphone open. */
  const recording = useRef(0);
  const listeningRef = useRef(false);

  useEffect(() => {
    if (phase !== "recording") return;
    const timer = setInterval(() => {
      setElapsedSeconds((current) => current + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [phase]);

  const abandon = useEffectEvent(() => {
    if (!recordingRef.current) return;
    recordingRef.current = false;
    void activeBackend.cancel().catch(() => undefined);
  });
  // Leaving the screen never leaves the microphone open.
  useEffect(() => () => abandon(), []);

  async function pressIn() {
    if (recordingRef.current || !available) return;
    setNotice(null);
    partialRef.current = "";
    setPartial("");
    cancelingRef.current = false;
    setCanceling(false);
    setElapsedSeconds(0);
    recordingRef.current = true;
    recording.current += 1;
    const mine = recording.current;
    listeningRef.current = false;
    setListening(false);
    setDownload(undefined);
    setPhase("recording");
    try {
      await activeBackend.start(
        (text) => {
          if (!recordingRef.current) return;
          partialRef.current = text;
          setPartial(text);
        },
        (next) => {
          if (recordingRef.current && recording.current === mine) setDownload(next);
        },
      );
      if (!recordingRef.current || recording.current !== mine) {
        if (!recordingRef.current) await activeBackend.cancel().catch(() => undefined);
        return;
      }
      listeningRef.current = true;
      setListening(true);
    } catch {
      if (recording.current !== mine) return;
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
    setPartial("");
    setPhase("idle");
    setElapsedSeconds(0);
    await activeBackend.cancel().catch(() => undefined);
  }

  async function release() {
    if (!recordingRef.current) return;
    // Released before the microphone opened: there is nothing to transcribe.
    const shouldCancel = cancelingRef.current || !listeningRef.current;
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
      setPartial("");
      if (clean.length > 0) {
        onTranscript(clean);
        setPhase("transcribed");
      } else {
        setPhase("idle");
        setNotice("No speech detected.");
      }
    } catch {
      setPartial("");
      setPhase("idle");
      setNotice("Dictation failed. Try again.");
    }
  }

  return {
    phase,
    elapsedSeconds,
    canceling,
    notice,
    listening: phase === "recording" && listening,
    download: phase === "recording" && !listening ? download : undefined,
    partial,
    available,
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
