import {
  checkTerminalImageSize,
  ImagePasteFailure,
  terminalImageNotice,
} from "@sigo/terminals/client";
import type { TerminalImageType } from "@sigo/terminals/contract";
import { toByteArray } from "react-native-quick-base64";

import type { ChannelControl } from "./terminal-channel.ts";
import type { ClipboardContent } from "./terminal-system-paste.tsx";

/**
 * Paste an image into the terminal (image records on the data channel, ADR-0027 / ADR-0028): takes control first if needed,
 * calls `onCommit` before sending image records (after which interruption outcomes are unknown).
 * Returns whether the path was written; upload, format, or path failures throw `ImagePasteFailure`.
 */
/** Why a paste brought nothing in, by what the clipboard held. */
export const CLIPBOARD_FAILURES: Readonly<
  Record<"empty" | "unsupported" | "too-large" | "failed", string>
> = {
  empty: "Nothing to paste from the clipboard.",
  unsupported: "Could not upload image. The image format is invalid or unsupported.",
  "too-large": "Could not upload image. A single image cannot exceed 8 MiB.",
  failed: "Could not read the clipboard. Please try again.",
};

export type TerminalImagePaste = (
  image: { type: TerminalImageType; data: Uint8Array },
  signal: AbortSignal,
  onCommit: () => void,
) => Promise<"written" | "unsent">;

export interface TerminalClipboardOperation {
  readonly signal: AbortSignal;
  cancel(): void;
  controlChanged(next: ChannelControl): void;
  complete(content: ClipboardContent): Promise<void>;
}

export function startTerminalClipboard({
  lifetime,
  control,
  paste,
  ready,
  ownsFeedback,
  report,
  onText,
}: {
  lifetime: AbortSignal;
  control: ChannelControl;
  /** Present only when this connection supports image pasting. */
  paste: TerminalImagePaste | undefined;
  /** Whether pasting can start right now (frame dimensions known, no take-control or send in flight). */
  ready: () => boolean;
  ownsFeedback: () => boolean;
  report: (message: string) => void;
  onText: (text: string) => void;
}): TerminalClipboardOperation {
  const controller = new AbortController();
  const signal = AbortSignal.any([lifetime, controller.signal]);
  let committing = false;
  let completed = false;
  let unknownReported = false;
  const failures = CLIPBOARD_FAILURES;

  function cancel() {
    controller.abort();
  }

  function reportUnknown() {
    if (unknownReported || !ownsFeedback()) return;
    unknownReported = true;
    report(terminalImageNotice.unknown);
  }

  function interrupted() {
    if (committing) reportUnknown();
  }

  return {
    signal,
    cancel,
    controlChanged(next) {
      // Local take control also advances the epoch; only invalidate an uncommitted paste when ownership moves elsewhere (another device takes control or releases).
      if (!committing && next.epoch !== control.epoch && next.owner !== "self") cancel();
    },
    async complete(content) {
      if (completed || signal.aborted) return;
      completed = true;
      if (content.kind === "text") {
        if (content.text) onText(content.text);
        return;
      }
      if (content.kind !== "image") {
        report(failures[content.kind]);
        return;
      }
      if (!paste) {
        report(terminalImageNotice.unavailable);
        return;
      }
      if (!ready()) {
        report(terminalImageNotice.changed);
        return;
      }
      signal.addEventListener("abort", interrupted, { once: true });
      try {
        const data = toByteArray(content.data);
        checkTerminalImageSize(data.length);
        const result = await paste({ type: content.type, data }, signal, () => {
          committing = true;
        });
        if (ownsFeedback()) report(result === "written" ? "" : terminalImageNotice.unsent);
      } catch (error) {
        const failure = error instanceof ImagePasteFailure;
        if (committing && !failure) reportUnknown();
        else if (!signal.aborted && ownsFeedback())
          report(failure ? error.message : terminalImageNotice.failed);
      } finally {
        signal.removeEventListener("abort", interrupted);
      }
    },
  };
}
