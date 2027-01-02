import {
  assigneeAccountId,
  findTaskStatusByRole,
  memberAssignee,
  TASK_PRIORITY_LABELS,
  type TaskPriority,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";

import { formatShortDueDate } from "./task-glyphs.tsx";
import { resolvedTaskStatusChange } from "./task-status-resolution.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

/** What the properties of a Task page change, each with the notice that offers to undo it. */
export function useTaskDetailChanges({
  task,
  reference,
  displayIdentifier,
  currentStatusId,
  statusById,
  memberNameById,
  projects,
  requestAssign,
  closePicker,
}: {
  readonly task: TaskRow;
  readonly reference: string;
  readonly displayIdentifier: string;
  readonly currentStatusId: string;
  readonly statusById: ReadonlyMap<string, TaskStatusRow>;
  readonly memberNameById: ReadonlyMap<string, string>;
  readonly projects: readonly WorkspaceProject[];
  /** Asks first when the change ends the work of an agent. */
  readonly requestAssign: (
    tasks: readonly TaskRow[],
    accountId: string | null,
    apply: () => void,
  ) => void;
  readonly closePicker: () => void;
}) {
  const { canMutate, updateTask } = useWorkspaceTasksSession();

  function changeStatus(statusId: string) {
    closePicker();
    const target = resolvedTaskStatusChange(statusId, statusById);
    if (!canMutate || target.id === currentStatusId) return;
    updateTask(task, { statusId: target.id }, `${reference} moved to ${target.name}`);
  }

  function changePriority(priority: TaskPriority) {
    closePicker();
    if (!canMutate || priority === task.priority) return;
    updateTask(
      task,
      { priority },
      `${reference} priority set to ${TASK_PRIORITY_LABELS[priority]}`,
    );
  }

  function changeAssignee(accountId: string | null) {
    closePicker();
    if (!canMutate || accountId === assigneeAccountId(task.assignee)) return;
    const message =
      accountId === null
        ? `${reference} unassigned`
        : `${reference} assigned to ${memberNameById.get(accountId) ?? "member"}`;
    requestAssign([task], accountId, () =>
      updateTask(task, { assignee: memberAssignee(accountId) }, message),
    );
  }

  function changeDueDate(dueDate: string | null) {
    closePicker();
    if (!canMutate || dueDate === task.dueDate) return;
    const message =
      dueDate === null
        ? `${reference} due date cleared`
        : `${reference} due ${formatShortDueDate(dueDate)}`;
    updateTask(task, { dueDate }, message);
  }

  function changeProject(projectId: string | null) {
    if (!canMutate || task.parentTaskId !== null || task.projectId === projectId) return;
    const name = projects.find(({ id }) => id === projectId)?.name;
    updateTask(
      task,
      { projectId },
      name ? `Moved ${displayIdentifier} to ${name}` : `Removed Project from ${displayIdentifier}`,
    );
  }

  const canceled = findTaskStatusByRole([...statusById.values()], "canceled");
  const isCanceled = statusById.get(currentStatusId)?.category === "canceled";

  return {
    changeStatus,
    changePriority,
    changeAssignee,
    changeDueDate,
    changeProject,
    /** Undefined when the Task cannot be canceled. */
    cancelTask: canMutate && canceled && !isCanceled ? () => changeStatus(canceled.id) : undefined,
  };
}
