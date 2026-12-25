import {
  ImagePasteFailure,
  terminalImageNotice,
  terminalImagePasteResult,
} from "@sigo/terminals/client";
import { toByteArray } from "react-native-quick-base64";

import type { TerminalChannel } from "./terminal-channel.ts";
import type { TerminalDraftTarget } from "./terminal-drafts.ts";
import { terminalPictures } from "./terminal-pictures.ts";

/** The shared notices ask to paste again; here the picture is still in the message box. */
const FAILURES: Readonly<Record<string, string>> = {
  [terminalImageNotice.failed]: "Could not finish uploading the picture. Send again.",
  [terminalImageNotice.unsent]: "The picture was not added to the terminal. Send again.",
};

/** A picture of a draft that did not get in; `message` says so to the person who sent it. */
export class PictureNotSent extends Error {}

/**
 * The pictures of a draft, before its text: each file lands on the computer and its path in the program's input, with a
 * space after it. One that arrived leaves the message box, so sending again never adds it twice.
 */
export async function sendTerminalPictures({
  channel,
  epoch,
  target,
  bracketed,
  signal,
}: {
  readonly channel: Pick<TerminalChannel, "pasteImage" | "input">;
  readonly epoch: number;
  readonly target: TerminalDraftTarget;
  /** Whether the program enabled bracketed paste. */
  readonly bracketed: boolean;
  readonly signal: AbortSignal;
}): Promise<void> {
  for (const { id, type, data } of terminalPictures.get(target)) {
    const result = await channel.pasteImage(
      epoch,
      { type, data: toByteArray(data), bracketed },
      signal,
    );
    try {
      if (terminalImagePasteResult(result) === "unsent")
        throw new ImagePasteFailure(terminalImageNotice.unsent);
    } catch (error) {
      if (!(error instanceof ImagePasteFailure)) throw error;
      throw new PictureNotSent(FAILURES[error.message] ?? error.message);
    }
    terminalPictures.remove(target, id);
    await channel.input(epoch, Uint8Array.of(0x20));
  }
}
