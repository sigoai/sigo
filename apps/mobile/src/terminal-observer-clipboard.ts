// Terminal observer clipboard: text/image paste into the draft and screen-text reading.
import {
  ImagePasteFailure,
  terminalImageNotice,
  terminalImagePasteResult,
} from "@sigo/terminals/client";
import type { MutableRefObject } from "react";
import { AppState } from "react-native";

import { InputRejected } from "./terminal-channel.ts";
import {
  startTerminalClipboard,
  type TerminalClipboardOperation,
  type TerminalImagePaste,
} from "./terminal-clipboard-operation.ts";
import { insertClipboardText, type DraftSelection } from "./terminal-draft-selection.ts";
import type { TerminalSurface, Viewer } from "./terminal-observer-surface.ts";
import { writable } from "./terminal-observer-surface.ts";
import type { TerminalModes } from "./ui/index.ts";

export function useTerminalClipboard(ctx: {
  readonly viewer: MutableRefObject<Viewer | undefined>;
  readonly clipboard: MutableRefObject<TerminalClipboardOperation | undefined>;
  readonly terminal: MutableRefObject<TerminalSurface | null>;
  readonly flowView: MutableRefObject<{ readText(): string } | null>;
  readonly draftRevision: MutableRefObject<number>;
  readonly draftSelection: MutableRefObject<DraftSelection | undefined>;
  readonly latestModes: MutableRefObject<TerminalModes>;
  readonly draft: string;
  readonly visible: boolean;
  readonly readingText: boolean;
  readonly status: string;
  readonly setPasteNotice: (message: string) => void;
  readonly setDraft: (text: string) => void;
  readonly setPasteSelection: (selection: DraftSelection | undefined) => void;
  readonly setScreenText: (text: string | undefined) => void;
  readonly isCurrentPaste: (paste: TerminalClipboardOperation) => boolean;
  readonly rememberPaste: (paste: TerminalClipboardOperation) => void;
  readonly takeControl: (showOperation?: boolean) => Promise<boolean>;
  readonly syncControl: (connection: Viewer) => void;
}) {
  const { viewer, clipboard, terminal, flowView, draftRevision, draftSelection, draft } = ctx;
  const { latestModes, visible, readingText, status } = ctx;

  function startPaste() {
    const connection = viewer.current;
    if (
      !visible ||
      readingText ||
      status !== "observing" ||
      !connection ||
      connection.signal.aborted ||
      AppState.currentState !== "active"
    )
      return;
    if (!connection.control) {
      ctx.setPasteNotice("Still connecting to the terminal. Try pasting again in a moment.");
      return;
    }
    clipboard.current?.cancel();
    ctx.setPasteNotice("");
    const revision = draftRevision.current;
    const selection = draftSelection.current;
    const channel = connection.channel;
    /** Paste image over a data-channel image record: implicitly take control first if needed and attach the ack epoch. */
    const pasteImage: TerminalImagePaste = async (image, pasteSignal, onCommit) => {
      if (!writable(connection) && !(await ctx.takeControl(false)))
        throw new ImagePasteFailure(terminalImageNotice.changed);
      pasteSignal.throwIfAborted();
      const epoch = connection.heldEpoch;
      if (!channel || epoch === undefined || !writable(connection))
        throw new ImagePasteFailure(terminalImageNotice.changed);
      onCommit();
      try {
        const result = await channel.pasteImage(
          epoch,
          { ...image, bracketed: latestModes.current.bracketedPaste },
          pasteSignal,
        );
        return terminalImagePasteResult(result);
      } catch (error) {
        if (!(error instanceof InputRejected)) throw error;
        // Chunk rejected (control moved elsewhere): drop held epoch just like InputRejected so the next paste or send re-takes control.
        delete connection.heldEpoch;
        ctx.syncControl(connection);
        return "unsent";
      }
    };
    const paste = startTerminalClipboard({
      lifetime: connection.signal,
      control: connection.control,
      paste: channel && pasteImage,
      ready: () =>
        connection.preferredGrid !== undefined &&
        connection.pending !== "take" &&
        connection.pending !== "send",
      ownsFeedback: () => ctx.isCurrentPaste(paste),
      report: ctx.setPasteNotice,
      onText(text) {
        // Keep the user's edits if the draft changed while the system clipboard provider was reading.
        if (draftRevision.current !== revision) return;
        const inserted = insertClipboardText(draft, selection, text);
        draftRevision.current += 1;
        draftSelection.current = inserted.selection;
        ctx.setDraft(inserted.value);
        ctx.setPasteSelection(inserted.selection);
      },
    });
    clipboard.current = paste;
    ctx.rememberPaste(paste);
    connection.cancelClipboard = () => paste.cancel();
    return paste;
  }

  async function readScreen() {
    clipboard.current?.cancel();
    if (flowView.current) {
      ctx.setScreenText(flowView.current.readText());
      return;
    }
    try {
      const screen = await terminal.current?.viewportText();
      if (screen !== undefined) ctx.setScreenText(screen);
    } catch {
      ctx.setScreenText("Could not read screen text right now.");
    }
  }

  return { startPaste, readScreen };
}
