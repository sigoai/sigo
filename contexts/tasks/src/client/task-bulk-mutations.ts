import type { WorkspaceOptimisticOp, WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  DELETE_MANY_TASKS_MUTATION,
  TASKS_COLLECTION,
  UNDO_TASK_BULK_MUTATION,
  UPDATE_MANY_TASKS_MUTATION,
  taskBulkDeleteResultSchema,
  sameAssignee,
  taskBulkUpdateResultSchema,
  type TaskBulkDeleteResult,
  type TaskBulkPatch,
  type TaskBulkUpdateResult,
  type TaskRow,
} from "../contract.ts";
import { selectTaskSubtree } from "../domain/task-subtree.ts";
import { tasksCollectionDescriptor } from "./task-collections.ts";

export interface TaskBulkMutationHandle {
  readonly mutationId: string;
  readonly count: number;
  readonly confirmedCount: Promise<number>;
  readonly undo: () => Promise<void>;
}

export function updateTaskBatch(
  session: WorkspaceSyncSession,
  selected: readonly TaskRow[],
  patch: TaskBulkPatch,
): TaskBulkMutationHandle | undefined {
  const inverse = selected.flatMap((task) => {
    const previous = {
      ...(patch.statusId !== undefined &&
        patch.statusId !== task.statusId && { statusId: task.statusId }),
      ...(patch.priority !== undefined &&
        patch.priority !== task.priority && { priority: task.priority }),
      ...(patch.assignee !== undefined &&
        !sameAssignee(patch.assignee, task.assignee) && { assignee: task.assignee }),
    };
    return Object.keys(previous).length > 0 ? [{ id: task.id, patch: previous }] : [];
  });
  if (inverse.length === 0) return undefined;
  const mutationId = uuidv7();
  const confirmed = session
    .mutate({
      mutationId,
      type: UPDATE_MANY_TASKS_MUTATION,
      payload: { ids: selected.map(({ id }) => id), patch, undoable: true },
      optimistic: inverse.map(({ id }) => patchTask(id, patch)),
    })
    .then((ack) => taskBulkUpdateResultSchema.parse(ack.result));
  let preview: TaskBulkUpdateResult["inverse"] = inverse;
  return {
    mutationId,
    count: inverse.length,
    confirmedCount: confirmed.then((result) => {
      preview = result.inverse;
      return preview.length;
    }),
    undo: () => {
      const tasks = session.getCollection(tasksCollectionDescriptor);
      const matches = preview.every(({ id, patch: previous }) => {
        const current = tasks.get(id);
        return (
          current &&
          (previous.statusId === undefined || current.statusId === patch.statusId) &&
          (previous.priority === undefined || current.priority === patch.priority) &&
          (previous.assignee === undefined ||
            (patch.assignee !== undefined && sameAssignee(current.assignee, patch.assignee)))
        );
      });
      return undoBulk(
        session,
        mutationId,
        matches ? preview.map(({ id, patch }) => patchTask(id, patch)) : [],
      );
    },
  };
}

function patchTask(id: string, patch: TaskBulkPatch): WorkspaceOptimisticOp {
  return {
    collection: TASKS_COLLECTION,
    op: "patch",
    id,
    patch: { ...patch, updatedAt: Date.now() },
  };
}

export function deleteTaskBatch(
  session: WorkspaceSyncSession,
  selected: readonly TaskRow[],
): TaskBulkMutationHandle {
  const tasks = session.getCollection(tasksCollectionDescriptor);
  const rows = selectTaskSubtree(tasks.list(), ...selected);
  const mutationId = uuidv7();
  const confirmed = session
    .mutate({
      mutationId,
      type: DELETE_MANY_TASKS_MUTATION,
      payload: { ids: selected.map(({ id }) => id) },
      optimistic: rows.map(({ id }) => ({ collection: TASKS_COLLECTION, op: "delete", id })),
    })
    .then((ack) => taskBulkDeleteResultSchema.parse(ack.result));
  let preview = rows;
  return {
    mutationId,
    count: rows.length,
    confirmedCount: confirmed.then(({ deletedTaskIds }: TaskBulkDeleteResult) => {
      const affected = new Set(deletedTaskIds);
      preview = rows.filter(({ id }) => affected.has(id));
      return affected.size;
    }),
    undo: () =>
      undoBulk(
        session,
        mutationId,
        preview.some(({ id }) => tasks.get(id))
          ? []
          : preview.map((item) => ({
              collection: TASKS_COLLECTION,
              op: "upsert",
              item,
            })),
      ),
  };
}

async function undoBulk(
  session: WorkspaceSyncSession,
  operationId: string,
  optimistic: WorkspaceOptimisticOp[],
): Promise<void> {
  await session.mutate({
    mutationId: uuidv7(),
    type: UNDO_TASK_BULK_MUTATION,
    payload: { operationId },
    optimistic,
  });
}
