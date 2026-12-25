import type { ClipboardContent } from "./terminal-system-paste.tsx";

/** Why a paste brought nothing in, by what the clipboard held. */
export const CLIPBOARD_FAILURES: Readonly<
  Record<"empty" | "unsupported" | "too-large" | "failed", string>
> = {
  empty: "Nothing to paste from the clipboard.",
  unsupported: "Could not upload image. The image format is invalid or unsupported.",
  "too-large": "Could not upload image. A single image cannot exceed 8 MiB.",
  failed: "Could not read the clipboard. Please try again.",
};

/** One read of the system clipboard: the native side hands over its content once, unless it was cancelled. */
export interface TerminalClipboardOperation {
  readonly signal: AbortSignal;
  cancel(): void;
  complete(content: ClipboardContent): void | Promise<void>;
}

/** A paste into the message box: text goes into the draft, a picture waits beside it. */
export function startTerminalClipboard({
  report,
  onText,
  onPicture,
}: {
  report: (message: string) => void;
  onText: (text: string) => void;
  onPicture: (picture: Extract<ClipboardContent, { kind: "image" }>) => void;
}): TerminalClipboardOperation {
  const controller = new AbortController();
  let completed = false;
  return {
    signal: controller.signal,
    cancel: () => controller.abort(),
    complete(content) {
      if (completed || controller.signal.aborted) return;
      completed = true;
      if (content.kind === "text") {
        if (content.text) onText(content.text);
      } else if (content.kind === "image") onPicture(content);
      else report(CLIPBOARD_FAILURES[content.kind]);
    },
  };
}
