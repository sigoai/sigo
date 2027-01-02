import type { TaskViewLayout } from "@sigo/tasks/contract";
import { useEffect, useEffectEvent } from "react";

import { taskOccurrence, type VirtualListItem } from "./task-list-items.ts";
import type {
  ActiveRowPickerKind,
  ActiveTaskRow,
  TaskListRowState,
} from "./task-list-row-state.ts";
import type { taskManualOrderActions } from "./task-manual-order.ts";
import { isEditableShortcutTarget, isTaskComposingKey } from "./task-undo-stack.ts";
import type { useTaskBulkActions } from "./use-task-bulk-actions.ts";
import type { TaskListRowOrder } from "./use-task-list-rows.ts";
import type { useTaskListSelection } from "./use-task-list-selection.ts";

export function handleTaskSelectionShortcut(
  event: KeyboardEvent,
  active: ActiveTaskRow | null,
  manualOrder: ReturnType<typeof taskManualOrderActions>,
  selection: ReturnType<typeof useTaskListSelection>,
  bulk: ReturnType<typeof useTaskBulkActions>,
  closePicker: () => void,
) {
  if (manualOrder.handleShortcut(event, active?.taskId ?? null, active?.occurrence)) return true;
  if (
    active &&
    event.key.toLowerCase() === "x" &&
    !event.shiftKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey
  ) {
    if (!event.repeat) selection.toggleRow(active.taskId, false, active.occurrence);
    return true;
  }
  const handled = bulk.handleShortcut(event);
  if (handled) closePicker();
  return handled;
}

interface UseTaskListKeyboardOptions {
  readonly canMutate: boolean;
  readonly newTaskOpen: boolean;
  readonly layout: TaskViewLayout;
  readonly projectId: string | undefined;
  readonly flatItems: readonly VirtualListItem[];
  readonly getRowOrder: () => TaskListRowOrder;
  readonly rowState: TaskListRowState;
  readonly resolveActive: (selected: string | null) => ActiveTaskRow | null;
  readonly onOpenTask: (task: import("@sigo/tasks/contract").TaskRow) => void;
  readonly openNewTask: (task?: undefined, projectId?: string) => void;
  readonly deleteTask: (task: import("@sigo/tasks/contract").TaskRow) => void;
  readonly onSelectionShortcut: (event: KeyboardEvent, active: ActiveTaskRow | null) => boolean;
  readonly scrollToTask: (occurrence: string) => void;
  /** Closes `Find in view`; absent while it is closed or a selection has the Escape key. */
  readonly closeFind: (() => void) | undefined;
}

const PICKERS: ReadonlyMap<string, ActiveRowPickerKind> = new Map([
  ["l", "labels"],
  ["s", "status"],
  ["p", "priority"],
  ["a", "assignee"],
]);
const SHIFT_PICKERS: ReadonlyMap<string, ActiveRowPickerKind> = new Map([["d", "dueDate"]]);

/** Global Task list shortcuts: C, J/K or arrows, Enter, S/P/A/Shift+D, and Cmd+Backspace. */
export function useTaskListKeyboard({
  canMutate,
  newTaskOpen,
  layout,
  projectId,
  flatItems,
  getRowOrder,
  rowState,
  resolveActive,
  onOpenTask,
  openNewTask,
  deleteTask,
  scrollToTask,
  closeFind,
  onSelectionShortcut,
}: UseTaskListKeyboardOptions) {
  const handleWindowKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (isTaskComposingKey(event) || event.defaultPrevented) return;
    if (newTaskOpen) return;
    if (isEditableShortcutTarget(event.target)) return;
    if (event.target instanceof Element && event.target.closest('[role="dialog"], [role="menu"]')) {
      return;
    }

    const key = event.key;
    const lower = key.toLowerCase();
    const hasModifier = event.metaKey || event.ctrlKey || event.altKey;

    // `C`: open New Task dialog anywhere in a Workspace (non-Guest).
    if (!hasModifier && !event.shiftKey && lower === "c") {
      if (!canMutate) return;
      event.preventDefault();
      openNewTask(undefined, projectId);
      return;
    }

    if (!hasModifier && key === "Escape" && closeFind) {
      event.preventDefault();
      closeFind();
      return;
    }

    if (layout === "kanban") return;
    const active = resolveActive(rowState.selected());
    const occurrence = active?.occurrence;
    if (canMutate && onSelectionShortcut(event, active)) {
      event.preventDefault();
      return;
    }

    // List navigation (`ArrowDown`/`J`, `ArrowUp`/`K`, `Enter`).
    if (!hasModifier && !event.shiftKey && (key === "ArrowDown" || lower === "j")) {
      const { visibleOccurrences } = getRowOrder();
      if (visibleOccurrences.length === 0) return;
      event.preventDefault();
      const currentIdx = occurrence ? visibleOccurrences.indexOf(occurrence) : -1;
      const nextId = visibleOccurrences[Math.min(visibleOccurrences.length - 1, currentIdx + 1)];
      if (nextId) {
        rowState.selectFromKeyboard(nextId);
        scrollToTask(nextId);
      }
      return;
    }

    if (!hasModifier && !event.shiftKey && (key === "ArrowUp" || lower === "k")) {
      const { visibleOccurrences } = getRowOrder();
      if (visibleOccurrences.length === 0) return;
      event.preventDefault();
      const currentIdx = occurrence ? visibleOccurrences.indexOf(occurrence) : 0;
      const prevId = visibleOccurrences[Math.max(0, currentIdx - 1)];
      if (prevId) {
        rowState.selectFromKeyboard(prevId);
        scrollToTask(prevId);
      }
      return;
    }

    if (!hasModifier && !event.shiftKey && key === "Enter" && occurrence) {
      if (event.target instanceof HTMLButtonElement || event.target instanceof HTMLAnchorElement) {
        return;
      }
      const task = flatItems.find(
        (item): item is Extract<VirtualListItem, { kind: "task" }> =>
          item.kind === "task" && taskOccurrence(item) === occurrence,
      )?.task;
      if (task) {
        event.preventDefault();
        onOpenTask(task);
      }
      return;
    }

    if (!canMutate || !occurrence) return;

    // `L`, `S`, `P`, `A`, and `Shift D` open a picker on the active row.
    const picker = hasModifier ? undefined : (event.shiftKey ? SHIFT_PICKERS : PICKERS).get(lower);
    if (picker) {
      event.preventDefault();
      rowState.selectFromKeyboard(occurrence);
      scrollToTask(occurrence);
      rowState.openPicker(occurrence, picker);
      return;
    }
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey &&
      key === "Backspace"
    ) {
      const task = flatItems.find(
        (item): item is Extract<VirtualListItem, { kind: "task" }> =>
          item.kind === "task" && taskOccurrence(item) === occurrence,
      )?.task;
      if (task) {
        event.preventDefault();
        rowState.closePicker();
        deleteTask(task);
      }
    }
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.addEventListener("keydown", handleWindowKeyDown);
    return () => window.removeEventListener("keydown", handleWindowKeyDown);
  }, []);
}
