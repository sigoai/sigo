import { act, useEffect } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { dictationModeStore } from "../storage/preferences-storage.ts";
import type { VoiceDictationBackend, VoiceDictationState } from "./voice-dictation.ts";

vi.mock("expo", () => ({ requireOptionalNativeModule: () => null }));

const { formatRecordingElapsed, isVoiceCancelDrag, mergeDictatedDraft, useVoiceDictation } =
  await import("./voice-dictation.ts");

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
