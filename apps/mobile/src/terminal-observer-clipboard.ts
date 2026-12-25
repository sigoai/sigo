// Terminal observer clipboard: pasting into the message box and screen-text reading.
import type { MutableRefObject } from "react";
import { AppState } from "react-native";

import { uploadablePicture } from "./terminal-attach-picture.ts";
import {
  CLIPBOARD_FAILURES,
  startTerminalClipboard,
  type TerminalClipboardOperation,
} from "./terminal-clipboard-operation.ts";
import { insertClipboardText, type DraftSelection } from "./terminal-draft-selection.ts";
import type { TerminalSurface } from "./terminal-observer-surface.ts";
import type { TerminalPicture } from "./terminal-pictures.ts";

/** A pasted picture up to this size uploads within seconds as it is. */
const QUICK_BASE64_LENGTH = 1024 * 1024;

export function useTerminalClipboard(ctx: {
  readonly clipboard: MutableRefObject<TerminalClipboardOperation | undefined>;
  readonly terminal: MutableRefObject<TerminalSurface | null>;
  readonly flowView: MutableRefObject<{ readText(): string } | null>;
  readonly draftRevision: MutableRefObject<number>;
  readonly draftSelection: MutableRefObject<DraftSelection | undefined>;
  readonly draft: string;
  readonly visible: boolean;
  readonly readingText: boolean;
  readonly setPasteNotice: (message: string) => void;
  readonly setDraft: (text: string) => void;
  readonly addPicture: (picture: Omit<TerminalPicture, "id">) => void;
  readonly setPasteSelection: (selection: DraftSelection | undefined) => void;
  readonly setScreenText: (text: string | undefined) => void;
}) {
  const { clipboard, terminal, flowView, draftRevision, draftSelection, draft } = ctx;

  /** Needs no connection: what is pasted waits in the message box. */
  function startPaste() {
    if (!ctx.visible || ctx.readingText || AppState.currentState !== "active") return;
    clipboard.current?.cancel();
    ctx.setPasteNotice("");
    const revision = draftRevision.current;
    const selection = draftSelection.current;
    const paste = startTerminalClipboard({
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
      onPicture({ type, data }) {
        const uri = `data:${type};base64,${data}`;
        // A GIF would lose its motion.
        if (data.length <= QUICK_BASE64_LENGTH || type === "image/gif") {
          ctx.addPicture({ uri, type, data });
          return;
        }
        uploadablePicture(uri).then(
          (picture) => ctx.addPicture(picture ?? { uri, type, data }),
          () => ctx.setPasteNotice(CLIPBOARD_FAILURES.failed),
        );
      },
    });
    clipboard.current = paste;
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
