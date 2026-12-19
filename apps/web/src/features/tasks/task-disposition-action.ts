import {
  closeTaskDescendantsOptimistically,
  taskStatusesCollectionDescriptor,
  tasksCollectionDescriptor,
  undoTaskDispositionOptimistically,
  updateTaskOptimistically,
} from "@sigo/tasks/client";
import {
  TASK_UPDATE_MANY_LIMIT,
  findTaskStatusByRole,
  indexLiveTaskChildren,
  isStatusCategoryClosed,
  resolveTaskStatus,
  selectTaskDisposition,
  type TaskRow,
} from "@sigo/tasks/contract";
import { WorkspaceSyncMutationRejectedError } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";

import type { TaskUndoStack } from "./task-undo-stack.ts";
import {
  formatMutationRejectionMessage,
  formatTaskRef,
  type TaskToastNotice,
} from "./workspace-tasks-sync-helpers.ts";

function subTasksLabel(count: number): string {
  return `${String(count)} sub-task${count === 1 ? "" : "s"}`;
}

export function closeTaskWithUndo({
  session,
  task,
  statusId,
  workspaceKey,
  toastMessage,
  stack,
  showToast,
}: {
  readonly session: WorkspaceSyncSession;
  readonly task: TaskRow;
  readonly statusId: string;
  readonly workspaceKey: string;
  readonly toastMessage: string;
  readonly stack: TaskUndoStack;
  readonly showToast: (notice: Omit<TaskToastNotice, "id">) => void;
}): boolean {
  const statuses = session.getCollection(taskStatusesCollectionDescriptor).list();
  const statusById = new Map(statuses.map((row) => [row.id, row]));
  const status = resolveTaskStatus(statusId, statusById);
  if (!status || !isStatusCategoryClosed(status.category)) return false;
  const targetStatusId = status.id;

  const collection = session.getCollection(tasksCollectionDescriptor);
  const current = collection.get(task.id);
  if (!current || current.deletedAt !== null) return true;
  const currentStatus = resolveTaskStatus(current.statusId, statusById);
  if ((currentStatus?.id ?? current.statusId) === targetStatusId) return true;
  const handle = updateTaskOptimistically(session, { id: task.id, statusId: targetStatusId });
  void handle.confirmed.catch(() => undefined);
  const parent = { id: task.id, operationId: handle.mutationId };
  const parentInverse = { previous: current, expectedStatusId: targetStatusId };

  const canceled = status.category === "canceled";
  const descendantStatus = (canceled && findTaskStatusByRole(statuses, "canceled")) || status;
  const descendantStatusId = descendantStatus.id;
  const ref = formatTaskRef(task, workspaceKey);
  const disposition = canceled
    ? "canceled"
    : status.roles.includes("accepted")
      ? "accepted"
      : "completed";
  let followUp: { operationId: string; rows: readonly TaskRow[] } | undefined;

  function undo() {
    const descendants = followUp && {
      ids: followUp.rows.map(({ id }) => id),
      operationId: followUp.operationId,
    };
    void undoTaskDispositionOptimistically(
      session,
      { parent, ...(descendants && { descendants }) },
      [
        parentInverse,
        ...(followUp?.rows ?? []).map((previous) => ({
          previous,
          expectedStatusId: descendantStatusId,
        })),
      ],
    ).catch(() => undefined);
  }

  function isCurrentUndo() {
    const latest = stack.peek();
    return latest?.kind === "workspace" && latest.mutationId === parent.operationId;
  }

  function openDescendants() {
    return selectTaskDisposition(indexLiveTaskChildren(collection.list()), task, statuses)
      .openDescendants;
  }

  function closeDescendants() {
    const latest = collection.get(task.id);
    if (!isCurrentUndo() || followUp) return;
    if (latest) {
      const latestStatuses = session.getCollection(taskStatusesCollectionDescriptor).list();
      const latestStatusById = new Map(latestStatuses.map((row) => [row.id, row]));
      const latestStatus = resolveTaskStatus(latest.statusId, latestStatusById);
      if ((latestStatus?.id ?? latest.statusId) !== targetStatusId) return;
    } else {
      return;
    }
    const rows = openDescendants();
    if (rows.length === 0 || rows.length > TASK_UPDATE_MANY_LIMIT) {
      showDispositionToast(rows.length);
      return;
    }

    const mutationId = uuidv7();
    followUp = { operationId: mutationId, rows };
    const confirmation = closeTaskDescendantsOptimistically(session, {
      mutationId,
      parent,
      descendants: rows,
      statusId: descendantStatusId,
    });
    showToast({
      kind: "undo",
      message: `${ref} and ${subTasksLabel(rows.length)} ${disposition}`,
      undoable: true,
    });
    void confirmation.catch((error: unknown) => {
      followUp = undefined;
      if (error instanceof WorkspaceSyncMutationRejectedError && isCurrentUndo()) {
        showToast({
          kind: "rejected",
          message: formatMutationRejectionMessage(error.rejection),
          undoable: true,
        });
      }
    });
  }

  function showDispositionToast(count: number) {
    const message =
      count === 0
        ? toastMessage
        : `${ref} ${disposition}. ${subTasksLabel(count)} ${count === 1 ? "is" : "are"} still open.`;
    showToast({
      kind: "undo",
      message,
      undoable: true,
      ...(count > TASK_UPDATE_MANY_LIMIT
        ? {
            detail: `Only up to ${String(TASK_UPDATE_MANY_LIMIT)} can be ${canceled ? "canceled" : "completed"} at once, so they stay as they are.`,
          }
        : count > 0 && {
            action: { label: canceled ? "Cancel all" : "Complete all", onSelect: closeDescendants },
          }),
    });
  }

  stack.push({ kind: "workspace", mutationId: parent.operationId, label: toastMessage, undo });
  showDispositionToast(openDescendants().length);
  return true;
}
