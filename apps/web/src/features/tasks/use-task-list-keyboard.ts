import { useEffect, useEffectEvent } from "react";

import { taskOccurrence, type VirtualListItem } from "./task-list-items.ts";
import type { ActiveRowPickerKind } from "./task-list-row.tsx";
import type { TaskLayout } from "./task-list-toolbar.tsx";
import type { taskManualOrderActions } from "./task-manual-order.ts";
import { isEditableShortcutTarget, isTaskComposingKey } from "./task-undo-stack.ts";
import type { useTaskBulkActions } from "./use-task-bulk-actions.ts";
import type { TaskListRowOrder } from "./use-task-list-rows.ts";
import type { useTaskListSelection } from "./use-task-list-selection.ts";

export function handleTaskSelectionShortcut(
  event: KeyboardEvent,
  id: string | null,
  activeTaskId: string | null,
  manualOrder: ReturnType<typeof taskManualOrderActions>,
  selection: ReturnType<typeof useTaskListSelection>,
  bulk: ReturnType<typeof useTaskBulkActions>,
  closePicker: () => void,
) {
  if (manualOrder.handleShortcut(event, id, activeTaskId ?? undefined)) return true;
  if (
    id &&
    event.key.toLowerCase() === "x" &&
    !event.shiftKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey
  ) {
    if (!event.repeat) selection.toggleRow(id, false, activeTaskId ?? id);
    return true;
  }
  const handled = bulk.handleShortcut(event);
  if (handled) closePicker();
  return handled;
}

interface UseTaskListKeyboardOptions {
  readonly canMutate: boolean;
  readonly newTaskOpen: boolean;
  readonly layout: TaskLayout;
  readonly projectId: string | undefined;
  readonly flatItems: readonly VirtualListItem[];
  readonly getRowOrder: () => TaskListRowOrder;
  readonly activeTaskId: string | null;
  readonly activeRowId: string | null;
  readonly onOpenTask: (task: import("@sigo/tasks/contract").TaskRow) => void;
  readonly openNewTask: (task?: undefined, projectId?: string) => void;
  readonly deleteTask: (task: import("@sigo/tasks/contract").TaskRow) => void;
  readonly setSelectedTaskId: (taskId: string | null) => void;
  readonly setActivePicker: (
    picker: { readonly taskId: string; readonly kind: ActiveRowPickerKind } | null,
  ) => void;
  readonly onSelectionShortcut: (event: KeyboardEvent, activeTaskId: string | null) => boolean;
  readonly scrollToTask: (taskId: string) => void;
}

/** Global Task list shortcuts: C, J/K or arrows, Enter, S/P/A/Shift+D, and Cmd+Backspace. */
export function useTaskListKeyboard({
  canMutate,
  newTaskOpen,
  layout,
  projectId,
  flatItems,
  getRowOrder,
  activeTaskId,
  activeRowId,
  onOpenTask,
  openNewTask,
  deleteTask,
  setSelectedTaskId,
  setActivePicker,
  scrollToTask,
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

    if (layout === "kanban") return;
    if (canMutate && onSelectionShortcut(event, activeRowId)) {
      event.preventDefault();
      return;
    }

    // List navigation (`ArrowDown`/`J`, `ArrowUp`/`K`, `Enter`).
    if (!hasModifier && !event.shiftKey && (key === "ArrowDown" || lower === "j")) {
      const { visibleOccurrences } = getRowOrder();
      if (visibleOccurrences.length === 0) return;
      event.preventDefault();
      const currentIdx = activeTaskId ? visibleOccurrences.indexOf(activeTaskId) : -1;
      const nextId = visibleOccurrences[Math.min(visibleOccurrences.length - 1, currentIdx + 1)];
      if (nextId) {
        setSelectedTaskId(nextId);
        scrollToTask(nextId);
      }
      return;
    }

    if (!hasModifier && !event.shiftKey && (key === "ArrowUp" || lower === "k")) {
      const { visibleOccurrences } = getRowOrder();
      if (visibleOccurrences.length === 0) return;
      event.preventDefault();
      const currentIdx = activeTaskId ? visibleOccurrences.indexOf(activeTaskId) : 0;
      const prevId = visibleOccurrences[Math.max(0, currentIdx - 1)];
      if (prevId) {
        setSelectedTaskId(prevId);
        scrollToTask(prevId);
      }
      return;
    }

    if (!hasModifier && !event.shiftKey && key === "Enter" && activeTaskId) {
      if (event.target instanceof HTMLButtonElement || event.target instanceof HTMLAnchorElement) {
        return;
      }
      const task = flatItems.find(
        (item): item is Extract<VirtualListItem, { kind: "task" }> =>
          item.kind === "task" && taskOccurrence(item) === activeTaskId,
      )?.task;
      if (task) {
        event.preventDefault();
        onOpenTask(task);
      }
      return;
    }

    if (!canMutate || !activeTaskId) return;

    if (!hasModifier && !event.shiftKey && lower === "l") {
      event.preventDefault();
      setSelectedTaskId(activeTaskId);
      scrollToTask(activeTaskId);
      setActivePicker({ taskId: activeTaskId, kind: "labels" });
      return;
    }

    // Single-key row property shortcuts (`S`, `P`, `A`, `Shift D`) and Delete (`Meta+Backspace`).
    if (!hasModifier && !event.shiftKey && lower === "s") {
      event.preventDefault();
      setSelectedTaskId(activeTaskId);
      scrollToTask(activeTaskId);
      setActivePicker({ taskId: activeTaskId, kind: "status" });
      return;
    }
    if (!hasModifier && !event.shiftKey && lower === "p") {
      event.preventDefault();
      setSelectedTaskId(activeTaskId);
      scrollToTask(activeTaskId);
      setActivePicker({ taskId: activeTaskId, kind: "priority" });
      return;
    }
    if (!hasModifier && !event.shiftKey && lower === "a") {
      event.preventDefault();
      setSelectedTaskId(activeTaskId);
      scrollToTask(activeTaskId);
      setActivePicker({ taskId: activeTaskId, kind: "owner" });
      return;
    }
    if (!hasModifier && event.shiftKey && lower === "d") {
      event.preventDefault();
      setSelectedTaskId(activeTaskId);
      scrollToTask(activeTaskId);
      setActivePicker({ taskId: activeTaskId, kind: "dueDate" });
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
          item.kind === "task" && taskOccurrence(item) === activeTaskId,
      )?.task;
      if (task) {
        event.preventDefault();
        setActivePicker(null);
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
