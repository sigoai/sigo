import { act, useEffect } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { dictationModeStore } from "../storage/preferences-storage.ts";
import type { VoiceDictationBackend, VoiceDictationState } from "./voice-dictation.ts";

vi.mock("expo", () => ({ requireOptionalNativeModule: () => null }));

const {
  createSystemVoiceDictationBackend,
  formatRecordingElapsed,
  isVoiceCancelDrag,
  mergeDictatedDraft,
  useVoiceDictation,
} = await import("./voice-dictation.ts");

function Harness({
  backend,
  onTranscript,
  onState,
}: {
  readonly backend: VoiceDictationBackend;
  readonly onTranscript: (text: string) => void;
  readonly onState: (state: VoiceDictationState) => void;
}) {
  const voice = useVoiceDictation({ onTranscript, backend });
  useEffect(() => {
    onState(voice);
  });
  return null;
}

describe("voice dictation (Decision 0053, IOSBotChat)", () => {
  it("merges dictated text into the existing draft without auto-sending and formats recording time", () => {
    expect(mergeDictatedDraft("", "  Also open a task for Chrome  ")).toBe(
      "Also open a task for Chrome",
    );
    expect(mergeDictatedDraft("Please check", "the Safari button")).toBe(
      "Please check the Safari button",
    );
    expect(mergeDictatedDraft("Existing", "   ")).toBe("Existing");
    expect(formatRecordingElapsed(4)).toBe("0:04");
    expect(formatRecordingElapsed(65)).toBe("1:05");
    expect(isVoiceCancelDrag(-60)).toBe(true);
    expect(isVoiceCancelDrag(-20)).toBe(false);
  });

  it("is available only with a native backend and the on-device mode", async () => {
    const start = vi.fn(async () => undefined);
    const backend = (available: boolean): VoiceDictationBackend => ({
      isAvailable: () => available,
      start,
      stop: vi.fn(async () => ""),
      cancel: vi.fn(async () => undefined),
    });
    let latest!: VoiceDictationState;
    const root = createRoot();
    const render = (available: boolean) =>
      act(() =>
        root.render(
          <Harness
            backend={backend(available)}
            onTranscript={vi.fn()}
            onState={(state) => {
              latest = state;
            }}
          />,
        ),
      );

    render(false);
    expect(latest.available).toBe(false);
    await act(async () => {
      await latest.pressIn();
    });
    expect(latest.phase).toBe("idle");

    render(true);
    expect(latest.available).toBe(true);
    act(() => dictationModeStore.setState("keyboard"));
    expect(latest.available).toBe(false);
    act(() => dictationModeStore.setState("off"));
    expect(latest.available).toBe(false);
    expect(start).not.toHaveBeenCalled();
    act(() => root.unmount());
    dictationModeStore.clear();
  });

  it("transcribes on release strictly into draft callback and discards on swipe-up cancel", async () => {
    const start = vi.fn(async () => undefined);
    const stop = vi.fn(async () => "Also open a task for the occasional Chrome failure; no rush");
    const cancel = vi.fn(async () => undefined);
    const backend: VoiceDictationBackend = {
      isAvailable: () => true,
      start,
      stop,
      cancel,
    };

    const transcripts: string[] = [];
    let latest!: VoiceDictationState;
    const root = createRoot();
    act(() =>
      root.render(
        <Harness
          backend={backend}
          onTranscript={(text) => transcripts.push(text)}
          onState={(state) => {
            latest = state;
          }}
        />,
      ),
    );

    expect(latest.phase).toBe("idle");
    await act(async () => {
      await latest.pressIn();
    });
    expect(latest.phase).toBe("recording");
    await act(async () => {
      await latest.release();
    });
    expect(latest.phase).toBe("transcribed");
    expect(transcripts).toEqual(["Also open a task for the occasional Chrome failure; no rush"]);

    // Swipe-up cancel discards speech and never invokes onTranscript.
    await act(async () => {
      await latest.pressIn();
    });
    act(() => {
      latest.moveDragY(-80);
    });
    expect(latest.canceling).toBe(true);
    await act(async () => {
      await latest.release();
    });
    expect(latest.phase).toBe("idle");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(transcripts).toHaveLength(1);
    act(() => root.unmount());
  });
});

describe("stopping before the microphone is open", () => {
  it("closes it again once permission is given, and says nothing", async () => {
    let allow: () => void = () => undefined;
    const backend = {
      isAvailable: () => true,
      start: vi.fn(() => new Promise<void>((resolve) => (allow = resolve))),
      stop: vi.fn(async () => "never"),
      cancel: vi.fn(async () => undefined),
    } satisfies VoiceDictationBackend;
    const states: VoiceDictationState[] = [];
    const onTranscript = vi.fn();
    act(() => dictationModeStore.setState("on_device"));
    act(() =>
      createRoot().render(
        <Harness
          backend={backend}
          onTranscript={onTranscript}
          onState={(state) => states.push(state)}
        />,
      ),
    );
    act(() => void states.at(-1)?.pressIn());
    expect(states.at(-1)).toMatchObject({ phase: "recording", listening: false });
    await act(async () => states.at(-1)?.release());
    expect(states.at(-1)).toMatchObject({ phase: "idle", notice: null });

    backend.cancel.mockClear();
    await act(async () => allow());
    expect(backend.cancel).toHaveBeenCalledTimes(1);
    expect(backend.stop).not.toHaveBeenCalled();
    expect(states.at(-1)?.listening).toBe(false);
    expect(onTranscript).not.toHaveBeenCalled();
  });
});

describe("native dictation backend", () => {
  function nativeModule() {
    const listeners = new Set<{ name: string; listener: (event: unknown) => void }>();
    return {
      emit: (event: unknown, name = "onPartial") => {
        for (const entry of listeners) if (entry.name === name) entry.listener(event);
      },
      listeners,
      module: {
        isAvailable: () => true,
        startDictation: vi.fn(async () => undefined),
        stopDictation: vi.fn(async () => "run the tests"),
        cancelDictation: vi.fn(async () => undefined),
        addListener: (name: "onPartial" | "onDownload", listener: (event: unknown) => void) => {
          const entry = { name, listener };
          listeners.add(entry);
          return { remove: () => void listeners.delete(entry) };
        },
      },
    };
  }

  it("streams partial text while recording and drops malformed events", async () => {
    const { emit, listeners, module } = nativeModule();
    const backend = createSystemVoiceDictationBackend(module);
    const onPartial = vi.fn();
    const onDownload = vi.fn();
    await backend.start(onPartial, onDownload);
    emit({ language: "French", fraction: 0.138 }, "onDownload");
    emit({ language: "French", fraction: 2 }, "onDownload");
    expect(onDownload.mock.calls).toEqual([[{ language: "French", percent: 13 }]]);
    emit({ text: "run" });
    emit({ words: 1 });
    expect(onPartial.mock.calls).toEqual([["run"]]);
    await expect(backend.stop()).resolves.toBe("run the tests");
    expect(listeners.size).toBe(0);
  });

  it("stops listening when recording is refused, and is unavailable without the module", async () => {
    const { listeners, module } = nativeModule();
    module.startDictation.mockRejectedValueOnce(new Error("refused"));
    await expect(createSystemVoiceDictationBackend(module).start()).rejects.toThrow("refused");
    expect(listeners.size).toBe(0);
    expect(createSystemVoiceDictationBackend(null).isAvailable()).toBe(false);
  });
});
