import { useEffect, useEffectEvent } from "react";

import { taskOccurrence, type VirtualListItem } from "./task-list-items.ts";
import type { ActiveRowPickerKind } from "./task-list-row.tsx";
import type { TaskLayout } from "./task-list-toolbar.tsx";
import { isEditableShortcutTarget, isTaskComposingKey } from "./task-undo-stack.ts";

interface UseTaskListKeyboardOptions {
  readonly canMutate: boolean;
  readonly newTaskOpen: boolean;
  readonly layout: TaskLayout;
  readonly projectId: string | undefined;
  readonly flatItems: readonly VirtualListItem[];
  readonly visibleTaskIds: readonly string[];
  readonly activeTaskId: string | null;
  readonly idsByOccurrence: ReadonlyMap<string, string>;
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
  visibleTaskIds,
  activeTaskId,
  idsByOccurrence,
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
    if (
      canMutate &&
      onSelectionShortcut(event, activeTaskId ? (idsByOccurrence.get(activeTaskId) ?? null) : null)
    ) {
      event.preventDefault();
      return;
    }

    // List navigation (`ArrowDown`/`J`, `ArrowUp`/`K`, `Enter`).
    if (!hasModifier && !event.shiftKey && (key === "ArrowDown" || lower === "j")) {
      if (visibleTaskIds.length === 0) return;
      event.preventDefault();
      const currentIdx = activeTaskId ? visibleTaskIds.indexOf(activeTaskId) : -1;
      const nextId = visibleTaskIds[Math.min(visibleTaskIds.length - 1, currentIdx + 1)];
      if (nextId) {
        setSelectedTaskId(nextId);
        scrollToTask(nextId);
      }
      return;
    }

    if (!hasModifier && !event.shiftKey && (key === "ArrowUp" || lower === "k")) {
      if (visibleTaskIds.length === 0) return;
      event.preventDefault();
      const currentIdx = activeTaskId ? visibleTaskIds.indexOf(activeTaskId) : 0;
      const prevId = visibleTaskIds[Math.max(0, currentIdx - 1)];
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
