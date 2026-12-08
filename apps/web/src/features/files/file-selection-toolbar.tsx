import { formatSelectionReference, normalizeLineSelection, type LineRange } from "@sigo/code-view";
import { useEffect, useRef, useState } from "react";

import { CODE_LINE_HEIGHT } from "./code-line-viewer.tsx";

// Interactive line-range selection state and floating toolbar for File Peek (Decision 0081, FilePeek `selection`, SIGO-431):
// - Supports click-drag across code lines and Shift+click range extension.
// - Toolbar names the last focused terminal ("Send to <terminalName> ⌘↵"), displays the exact reference
//   in its title tooltip ("Inserts <relPath>:<from>-<to>. Does not press Enter."), and offers "Copy".

const TOOLBAR_TOP_OFFSET_PX = 12;
const TOOLBAR_MIN_TOP_PX = 16;
const TOOLBAR_BOTTOM_MARGIN_PX = 52;

export interface FileSelectionToolbarProps {
  readonly path: string;
  readonly range: LineRange;
  readonly targetTerminalName?: string | undefined;
  readonly canSend: boolean;
  readonly sending?: boolean | undefined;
  /** Optional scroll offset of the code viewport so the toolbar tracks the bottom of the selection cleanly. */
  readonly scrollTop?: number | undefined;
  readonly viewportHeight?: number | undefined;
  readonly onSend: () => void;
  readonly onCopy: () => void;
  readonly onSendHoverChange?: ((hovered: boolean) => void) | undefined;
}

export function FileSelectionToolbar({
  path,
  range,
  targetTerminalName,
  canSend,
  sending = false,
  scrollTop = 0,
  viewportHeight,
  onSend,
  onCopy,
  onSendHoverChange,
}: FileSelectionToolbarProps) {
  const reference = formatSelectionReference(path, range);
  const rawTop = range.end * CODE_LINE_HEIGHT + TOOLBAR_TOP_OFFSET_PX - scrollTop;
  const maxTop =
    viewportHeight !== undefined && viewportHeight > TOOLBAR_BOTTOM_MARGIN_PX
      ? viewportHeight - TOOLBAR_BOTTOM_MARGIN_PX
      : rawTop;
  const top = Math.max(TOOLBAR_MIN_TOP_PX, Math.min(rawTop, maxTop));
  const buttonLabel = targetTerminalName ? `Send to ${targetTerminalName}` : "Send to terminal";

  return (
    <div
      role="toolbar"
      aria-label="Selection actions"
      data-slot="file-peek-selection-toolbar"
      className="file-peek-selection-toolbar"
      style={{ top }}
    >
      <button
        type="button"
        data-slot="file-peek-send-btn"
        disabled={!canSend || sending}
        title={`Inserts ${reference}. Does not press Enter.`}
        className="file-peek-send-btn"
        onClick={onSend}
        onPointerEnter={() => onSendHoverChange?.(true)}
        onPointerLeave={() => onSendHoverChange?.(false)}
        onFocus={() => onSendHoverChange?.(true)}
        onBlur={() => onSendHoverChange?.(false)}
      >
        {buttonLabel}
        <kbd className="file-peek-send-kbd">⌘↵</kbd>
      </button>
      <button
        type="button"
        data-slot="file-peek-copy-selection-btn"
        className="file-peek-copy-btn"
        onClick={onCopy}
      >
        Copy
      </button>
    </div>
  );
}

export interface UseCodeLineSelectionOptions {
  readonly path: string;
  readonly lineCount: number;
  readonly onSelectionStarted?: (() => void) | undefined;
}

export interface CodeLineSelectionController {
  readonly range: LineRange | null;
  readonly clear: () => void;
  readonly onLinePointerDown: (lineNumber: number, shiftKey: boolean) => void;
  readonly onLinePointerEnter: (lineNumber: number) => void;
}

/** Manages click-drag and Shift+click 1-based line range selection, resetting whenever the file path changes. */
export function useCodeLineSelection({
  path,
  lineCount,
  onSelectionStarted,
}: UseCodeLineSelectionOptions): CodeLineSelectionController {
  const [selectionState, setSelectionState] = useState<{
    readonly path: string;
    readonly anchor: number;
    readonly range: LineRange;
  } | null>(null);
  const draggingRef = useRef(false);

  const activeState = selectionState?.path === path ? selectionState : null;
  const range =
    activeState && lineCount > 0
      ? normalizeLineSelection(activeState.range.start, activeState.range.end, lineCount)
      : null;

  useEffect(() => {
    function stopDrag(): void {
      draggingRef.current = false;
    }
    window.addEventListener("pointerup", stopDrag);
    window.addEventListener("pointercancel", stopDrag);
    return () => {
      window.removeEventListener("pointerup", stopDrag);
      window.removeEventListener("pointercancel", stopDrag);
    };
  }, []);

  function clear(): void {
    draggingRef.current = false;
    setSelectionState(null);
  }

  function onLinePointerDown(lineNumber: number, shiftKey: boolean): void {
    if (lineCount <= 0) return;
    if (shiftKey && activeState) {
      const next = normalizeLineSelection(activeState.anchor, lineNumber, lineCount);
      setSelectionState({ path, anchor: activeState.anchor, range: next });
      return;
    }
    if (!activeState) {
      onSelectionStarted?.();
    }
    draggingRef.current = true;
    const single = normalizeLineSelection(lineNumber, lineNumber, lineCount);
    setSelectionState({ path, anchor: single.start, range: single });
  }

  function onLinePointerEnter(lineNumber: number): void {
    if (!draggingRef.current || lineCount <= 0) return;
    setSelectionState((current) => {
      if (!current || current.path !== path) return current;
      const next = normalizeLineSelection(current.anchor, lineNumber, lineCount);
      return { ...current, range: next };
    });
  }

  return { range, clear, onLinePointerDown, onLinePointerEnter };
}
