import { isAppleKeyboard } from "@sigo/keymap";
import type { UpdateTaskOptimisticallyInput } from "@sigo/tasks/client";
import type { TaskRow } from "@sigo/tasks/contract";

// Per-window Task Undo stack and keyboard target guard (Decision 0124, SIGO-653).
// Reused by Task list (SIGO-653) and Task detail (SIGO-654); strictly yields to editable inputs
// and Tiptap/Yjs rich-text editors (SIGO-655) so `Cmd+Z` never collides.

export type TaskUndoEntry =
  | {
      readonly kind: "update";
      readonly taskId: string;
      readonly label: string;
      readonly revertPatch: UpdateTaskOptimisticallyInput;
    }
  | {
      readonly kind: "workspace";
      readonly mutationId: string;
      readonly label: string;
      readonly undo: () => void;
    }
  | {
      readonly kind: "delete";
      readonly taskId: string;
      readonly label: string;
      readonly deletedTask: TaskRow;
    };

export interface TaskUndoStack {
  push(entry: TaskUndoEntry): void;
  remove(mutationId: string): void;
  pop(): TaskUndoEntry | undefined;
  peek(): TaskUndoEntry | undefined;
  clear(): void;
  size(): number;
}

const DEFAULT_MAX_UNDO_ENTRIES = 50;

export function createTaskUndoStack(maxSize: number = DEFAULT_MAX_UNDO_ENTRIES): TaskUndoStack {
  const entries: TaskUndoEntry[] = [];
  return {
    push(entry) {
      entries.push(entry);
      if (entries.length > maxSize) {
        entries.splice(0, entries.length - maxSize);
      }
    },
    remove(mutationId) {
      const index = entries.findIndex(
        (entry) => entry.kind === "workspace" && entry.mutationId === mutationId,
      );
      if (index >= 0) entries.splice(index, 1);
    },
    pop() {
      return entries.pop();
    },
    peek() {
      return entries[entries.length - 1];
    },
    clear() {
      entries.length = 0;
    },
    size() {
      return entries.length;
    },
  };
}

const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';

/** Returns true when a keyboard event targets an editable text field or rich-text editor. */
export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest(EDITABLE_SELECTOR) !== null;
}

/** Whether the current browser runs on an Apple keyboard layout (used for Cmd vs Ctrl keycap hints). */
export const isAppleTaskKeyboard: boolean = isAppleKeyboard(
  typeof navigator === "undefined" ? "" : navigator.userAgent,
);

/** Returns true while an IME composition session is active (Decision 0041 / CJK preservation). */
export function isTaskComposingKey(event: {
  readonly isComposing?: boolean | undefined;
  readonly keyCode?: number | undefined;
  readonly nativeEvent?: { readonly isComposing?: boolean; readonly keyCode?: number } | undefined;
}): boolean {
  const isComposing = event.isComposing ?? event.nativeEvent?.isComposing ?? false;
  const keyCode = event.keyCode ?? event.nativeEvent?.keyCode ?? 0;
  return isComposing || keyCode === 229;
}
