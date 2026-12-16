import { deleteTaskBatch, updateTaskBatch, type TaskBulkMutationHandle } from "@sigo/tasks/client";
import { TASK_UPDATE_MANY_LIMIT, type TaskBulkPatch, type TaskRow } from "@sigo/tasks/contract";
import { useState } from "react";

import type { TaskBulkPicker } from "./task-bulk-bar.tsx";
import type { WorkspaceTasksContextValue } from "./workspace-tasks-sync-context.tsx";

export function useTaskBulkActions(
  selected: readonly TaskRow[],
  session: WorkspaceTasksContextValue["session"],
  recordUndo: WorkspaceTasksContextValue["recordWorkspaceUndo"],
  clear: () => void,
) {
  const [picker, setPicker] = useState<TaskBulkPicker | null>(null);
  const canApply = selected.length > 0 && selected.length <= TASK_UPDATE_MANY_LIMIT;
  if (picker !== null && !canApply) setPicker(null);

  function record(handle: TaskBulkMutationHandle, message: string) {
    recordUndo(handle.mutationId, message, () => {
      void handle.undo().catch(() => undefined);
    });
    void handle.confirmedCount.catch(() => undefined);
  }

  function edit(patch: TaskBulkPatch, field: string) {
    setPicker(null);
    if (!session || !canApply) return;
    const handle = updateTaskBatch(session, selected, patch);
    if (handle) record(handle, `${field} changed on ${taskCount(handle.count)}`);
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
      case "a":
        if (canApply) setPicker("owner");
        return true;
      default:
        return false;
    }
  }

  return { picker, setPicker, edit, erase, clearSelection, handleShortcut };
}

function taskCount(count: number): string {
  return `${String(count)} Task${count === 1 ? "" : "s"}`;
}
