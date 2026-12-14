// Terminal observer session refs: native surface handles, reading position, and in-flight control references.
import { useRef, useState } from "react";

import type { TerminalClipboardOperation } from "./terminal-clipboard-operation.ts";
import type { DraftSelection } from "./terminal-draft-selection.ts";
import type { TerminalSurface, Viewer } from "./terminal-observer-surface.ts";
import type { FlowReadingPosition } from "./ui/patterns/terminal-flow/reading-position.ts";
import type { TerminalFlowViewHandle } from "./ui/patterns/terminal-flow/TerminalFlowView.tsx";

export function useObserverSessionRefs() {
  const terminal = useRef<TerminalSurface>(null);
  const flowView = useRef<TerminalFlowViewHandle>(null);
  const readingPosition = useRef<FlowReadingPosition>(undefined);
  const getReadingPosition = () => readingPosition.current;
  const saveReadingPosition = (position: FlowReadingPosition) => {
    readingPosition.current = position;
  };
  const viewer = useRef<Viewer | undefined>(undefined);
  const attemptSeq = useRef(0);
  const clipboardRef = useRef<TerminalClipboardOperation | undefined>(undefined);
  const draftSelection = useRef<DraftSelection | undefined>(undefined);
  const draftRevisionRef = useRef(0);
  return {
    terminal,
    flowView,
    getReadingPosition,
    saveReadingPosition,
    viewer,
    attemptSeq,
    clipboardRef,
    draftSelection,
    draftRevisionRef,
  };
}

/** Draft edits bump the revision so in-flight paste/send paths can tell the text changed. */
export function useDraftEditing(
  draftRevisionRef: { current: number },
  setDraft: (text: string) => void,
) {
  const [pasteSelection, setPasteSelection] = useState<DraftSelection>();
  function editDraft(text: string) {
    draftRevisionRef.current += 1;
    setPasteSelection(undefined);
    setDraft(text);
  }
  return { pasteSelection, setPasteSelection, editDraft };
}
