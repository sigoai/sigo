import {
  deleteTaskBatch,
  updateTaskBatchLabels,
  type TaskBulkMutationHandle,
} from "@sigo/tasks/client";
import { assigneeAccountId } from "@sigo/tasks/contract";
import {
  TASK_UPDATE_MANY_LIMIT,
  planTaskBoardMove,
  type TaskBoardMember,
  type TaskStatusRow,
  type TaskBoardGroup,
  type TaskBulkPatch,
  type TaskLabelDiff,
  type TaskLabelRow,
  type TaskRow,
} from "@sigo/tasks/contract";
import { useState } from "react";

import { moveWorkspaceBoardTasks } from "./task-board-move-actions.ts";
import type { TaskBulkPicker } from "./task-bulk-bar.tsx";
import type { WorkspaceTasksContextValue } from "./workspace-tasks-sync-context.tsx";

export interface TaskBulkLabelDraft {
  readonly edits: readonly TaskLabelDiff[];
  readonly created: readonly TaskLabelRow[];
}

const EMPTY_DRAFT: TaskBulkLabelDraft = { edits: [], created: [] };

export function useTaskBulkActions(
  selected: readonly TaskRow[],
  session: WorkspaceTasksContextValue["session"],
  recordUndo: WorkspaceTasksContextValue["recordWorkspaceUndo"],
  clear: () => void,
  statuses: readonly TaskStatusRow[],
  members: readonly TaskBoardMember[],
) {
  const selectionKey =
    selected.length > 0 ? JSON.stringify(selected.map(({ id }) => id).sort()) : "";
  const [picker, setCurrentPicker] = useState<TaskBulkPicker | null>(null);
  const [labelDraft, setLabelDraft] = useState(EMPTY_DRAFT);
  const [openingSelection, setOpeningSelection] = useState("");
  const canApply = selected.length > 0 && selected.length <= TASK_UPDATE_MANY_LIMIT;
  if (
    picker !== null &&
    (!canApply || (picker === "labels" && openingSelection !== selectionKey))
  ) {
    setCurrentPicker(null);
    setLabelDraft(EMPTY_DRAFT);
  }

  function setPicker(next: TaskBulkPicker | null) {
    if (next === "labels") setOpeningSelection(selectionKey);
    else setLabelDraft(EMPTY_DRAFT);
    setCurrentPicker(next);
  }

  function record(handle: TaskBulkMutationHandle, message: string) {
    recordUndo(handle.mutationId, message, () => {
      void handle.undo().catch(() => undefined);
    });
    void handle.confirmedCount.catch(() => undefined);
  }

  function edit(patch: TaskBulkPatch, field: string) {
    setPicker(null);
    if (!session || !canApply) return;
    const column: TaskBoardGroup | undefined =
      patch.statusId !== undefined
        ? { dimension: "status", value: patch.statusId }
        : patch.priority !== undefined
          ? { dimension: "priority", value: patch.priority }
          : patch.assignee !== undefined
            ? { dimension: "assignee", value: assigneeAccountId(patch.assignee) }
            : undefined;
    if (!column) return;
    const plan = planTaskBoardMove({
      tasks: selected,
      destination: { column },
      destinationTasks: [],
      statuses,
      members,
      ordering: "priority",
      canMutate: true,
    });
    if (plan.allowed && plan.positions.length)
      moveWorkspaceBoardTasks(
        session,
        plan.positions,
        recordUndo,
        field + " changed on " + taskCount(plan.positions.length),
      );
  }

  function commitLabels() {
    if (!session || !canApply) return;
    const handle = updateTaskBatchLabels(session, selected, labelDraft.edits, labelDraft.created);
    if (!handle) return;
    let unregister: (() => void) | undefined;
    const showUndo = () =>
      recordUndo(handle.mutationId, `Labels changed on ${taskCount(selected.length)}`, () => {
        void handle.undo().catch(() => undefined);
      });
    if (handle.count > 0) unregister = showUndo();
    void handle.confirmedCount
      .then((count) => {
        if (count === 0) unregister?.();
        else unregister ??= showUndo();
      })
      .catch(() => unregister?.());
  }

  function erase() {
    if (!session || !canApply) return;
    const handle = deleteTaskBatch(session, selected);
    record(handle, `${taskCount(handle.count)} deleted`);
    clearSelection();
  }

  function clearSelection() {
    setPicker(null);
    clear();
  }

  function handleShortcut(event: KeyboardEvent): boolean {
    if (selected.length === 0 || event.shiftKey || event.altKey) return false;
    if (event.key === "Backspace" && (event.metaKey || event.ctrlKey)) {
      erase();
      return true;
    }
    if (event.metaKey || event.ctrlKey) return false;
    switch (event.key.toLowerCase()) {
      case "escape":
        clearSelection();
        return true;
      case "s":
        if (canApply) setPicker("status");
        return true;
      case "p":
        if (canApply) setPicker("priority");
        return true;
      case "l":
        if (canApply) setPicker("labels");
        return true;
      case "a":
        if (canApply) setPicker("assignee");
        return true;
      default:
        return false;
    }
  }

  return {
    picker,
    setPicker,
    edit,
    commitLabels,
    labelDraft,
    setLabelDraft,
    erase,
    clearSelection,
    handleShortcut,
  };
}

function taskCount(count: number): string {
  return `${String(count)} Task${count === 1 ? "" : "s"}`;
}
