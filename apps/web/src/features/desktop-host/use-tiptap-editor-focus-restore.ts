import type { Editor } from "@tiptap/core";
import { useEffect } from "react";

import {
  createTiptapEditorFocusParticipant,
  registerEditorFocusParticipant,
} from "./editor-focus-registry.ts";

/** Registers a mounted TipTap editor for page focus selection/scroll capture and restoration. */
export function useTiptapEditorFocusRestore(
  editor: Editor | null | undefined,
  key: string | undefined,
): void {
  useEffect(() => {
    if (!editor || !key) return;
    return registerEditorFocusParticipant(createTiptapEditorFocusParticipant(key, editor));
  }, [editor, key]);
}
