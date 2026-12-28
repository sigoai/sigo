import { assigneeAccountId, memberAssignee } from "@sigo/tasks/contract";
import {
  TASK_PRIORITY_LABELS,
  resolveTaskStatus,
  type TaskPriority,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";

import { formatShortDueDate } from "./task-glyphs.tsx";
import { formatTaskRefForToast } from "./task-list-items.ts";
import { resolvedTaskStatusId } from "./task-status-resolution.ts";
import type { WorkspaceTasksContextValue } from "./workspace-tasks-sync-helpers.ts";

export function taskListRowActions({
  updateTask,
  closePicker,
  workspaceKey,
  statusById,
  memberNameById,
}: {
  readonly updateTask: WorkspaceTasksContextValue["updateTask"];
  readonly closePicker: () => void;
  readonly workspaceKey: string;
  readonly statusById: ReadonlyMap<string, TaskStatusRow>;
  readonly memberNameById: ReadonlyMap<string, string>;
}) {
  function handleChangeStatus(task: TaskRow, statusId: string) {
    closePicker();
    const targetStatus = resolveTaskStatus(statusId, statusById);
    const targetStatusId = targetStatus?.id ?? statusId;
    if (resolvedTaskStatusId(task.statusId, statusById) === targetStatusId) return;
    const statusName = targetStatus?.name ?? "Updated";
    const ref = formatTaskRefForToast(task, workspaceKey);
    updateTask(task, { statusId: targetStatusId }, `${ref} moved to ${statusName}`);
  }

  function handleChangePriority(task: TaskRow, priority: TaskPriority) {
    closePicker();
    if (task.priority === priority) return;
    const ref = formatTaskRefForToast(task, workspaceKey);
    updateTask(task, { priority }, `${ref} priority set to ${TASK_PRIORITY_LABELS[priority]}`);
  }

  function handleChangeAssignee(task: TaskRow, accountId: string | null) {
    closePicker();
    if (assigneeAccountId(task.assignee) === accountId) return;
    const ref = formatTaskRefForToast(task, workspaceKey);
    const assigneeName = accountId ? (memberNameById.get(accountId) ?? "member") : null;
    updateTask(
      task,
      { assignee: memberAssignee(accountId) },
      assigneeName ? `${ref} assigned to ${assigneeName}` : `${ref} unassigned`,
    );
  }

  function handleChangeDueDate(task: TaskRow, dueDate: string | null) {
    closePicker();
    if (task.dueDate === dueDate) return;
    const ref = formatTaskRefForToast(task, workspaceKey);
    updateTask(
      task,
      { dueDate },
      dueDate ? `${ref} due ${formatShortDueDate(dueDate)}` : `${ref} due date cleared`,
    );
  }

  return { handleChangeStatus, handleChangePriority, handleChangeAssignee, handleChangeDueDate };
}
