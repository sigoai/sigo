import { readTaskDescriptionSelection } from "@sigo/collab/schema";
import type { Editor } from "@tiptap/core";
import { ListTree } from "lucide-react";
import { useRef, useState, type RefObject } from "react";

import { Button } from "../../ui/button.tsx";
import type { CollabTiptapSurfaceProps } from "./task-collab-description-helpers.ts";
import { isAppleTaskKeyboard, isTaskComposingKey } from "./task-undo-stack.ts";

export function useTaskDescriptionSelectionToolbar(
  containerRef: RefObject<HTMLElement | null>,
  options: Pick<
    CollabTiptapSurfaceProps,
    "isBrief" | "readOnly" | "onConvertSelection" | "session"
  >,
) {
  const { isBrief, readOnly, onConvertSelection, session } = options;
  const [position, setPosition] = useState<{ readonly top: number; readonly left: number } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);

  function selectedEntries(editor: Editor, withAnchors = false) {
    if (readOnly || isBrief || !onConvertSelection || editor.view.composing) return [];
    const { from, to } = editor.state.selection;
    return readTaskDescriptionSelection(
      editor.state.doc,
      from,
      to,
      withAnchors ? session.document : undefined,
    );
  }

  function sync(editor: Editor) {
    const container = containerRef.current;
    if (!container || selectedEntries(editor).length === 0) {
      setPosition(null);
      return;
    }
    const selection = editor.view.coordsAtPos(editor.state.selection.from);
    const box = container.getBoundingClientRect();
    setPosition({
      top: selection.top - box.top,
      left: Math.max(0, Math.min(selection.left - box.left, box.width - 238)),
    });
  }

  function convert(editor: Editor): boolean {
    const selection = selectedEntries(editor, true);
    if (!onConvertSelection || selection.length === 0) return false;
    if (pending.current) return true;
    pending.current = true;
    setError(null);
    void session
      .retrySave()
      .then((saved) => {
        if (!saved) throw new Error("Could not save the selection on this device.");
        onConvertSelection(selection);
        if (!editor.isDestroyed) editor.commands.setTextSelection(editor.state.selection.to);
      })
      .catch((cause: unknown) => {
        setError(
          cause instanceof Error ? cause.message : "Could not save the conversion on this device.",
        );
      })
      .finally(() => {
        pending.current = false;
      });
    return true;
  }

  function handleKeyDown(event: KeyboardEvent, editor: Editor | null): boolean {
    if (
      !editor ||
      isTaskComposingKey(event) ||
      event.defaultPrevented ||
      (!event.metaKey && !event.ctrlKey) ||
      !event.shiftKey ||
      event.altKey ||
      event.key.toLowerCase() !== "o" ||
      !convert(editor)
    )
      return false;
    event.preventDefault();
    return true;
  }

  return { sync, handleKeyDown, convert, position: readOnly ? null : position, error };
}

export function TaskDescriptionSelectionToolbar({
  toolbar,
  editor,
}: {
  readonly toolbar: ReturnType<typeof useTaskDescriptionSelectionToolbar>;
  readonly editor: Editor | null;
}) {
  return (
    <>
      {toolbar.error && (
        <p role="alert" className="text-label text-status-attention">
          {toolbar.error}
        </p>
      )}
      {toolbar.position && editor && (
        <div
          role="toolbar"
          aria-label="Text"
          className="absolute z-20 -mt-1.5 flex -translate-y-full items-center rounded-card bg-surface-popover p-1 text-fg-on-popover shadow-overlay ring-1 ring-line-overlay"
          style={toolbar.position}
        >
          <Button
            type="button"
            variant="ghost"
            size="small"
            className="gap-2 bg-fill-hover whitespace-nowrap"
            aria-keyshortcuts={isAppleTaskKeyboard ? "Meta+Shift+O" : "Control+Shift+O"}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => toolbar.convert(editor)}
          >
            <ListTree aria-hidden="true" className="size-3.5 text-fg-muted" />
            Convert to sub-tasks
            <kbd className="text-caption text-fg-subtle">
              {isAppleTaskKeyboard ? "\u2318\u21e7O" : "Ctrl+Shift+O"}
            </kbd>
          </Button>
        </div>
      )}
    </>
  );
}
