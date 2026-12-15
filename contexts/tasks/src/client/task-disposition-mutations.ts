import type { WorkspaceOptimisticOp, WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  TASKS_COLLECTION,
  UNDO_TASK_DISPOSITION_MUTATION,
  UPDATE_MANY_TASKS_MUTATION,
  taskBatchUpdateResultSchema,
  type TaskBatchUpdateResult,
  type TaskRow,
  type UndoTaskDispositionInput,
} from "../contract.ts";
import { tasksCollectionDescriptor } from "./task-collections.ts";

function optimisticStatus(id: string, statusId: string, updatedAt: number): WorkspaceOptimisticOp {
  return { collection: TASKS_COLLECTION, op: "patch", id, patch: { statusId, updatedAt } };
}

export function closeTaskDescendantsOptimistically(
  session: WorkspaceSyncSession,
  input: {
    readonly mutationId: string;
    readonly parent: UndoTaskDispositionInput["parent"];
    readonly descendants: readonly TaskRow[];
    readonly statusId: string;
  },
): Promise<TaskBatchUpdateResult> {
  const now = Date.now();
  return session
    .mutate({
      mutationId: input.mutationId,
      type: UPDATE_MANY_TASKS_MUTATION,
      payload: {
        ids: input.descendants.map(({ id }) => id),
        patch: { statusId: input.statusId },
        closeDescendantsOf: input.parent,
      },
      optimistic: input.descendants.map(({ id }) => optimisticStatus(id, input.statusId, now)),
    })
    .then((ack) => taskBatchUpdateResultSchema.parse(ack.result));
}

export function undoTaskDispositionOptimistically(
  session: WorkspaceSyncSession,
  input: UndoTaskDispositionInput,
  inverse: readonly { previous: TaskRow; expectedStatusId: string }[],
): Promise<TaskBatchUpdateResult> {
  const now = Date.now();
  const tasks = session.getCollection(tasksCollectionDescriptor);
  const allMatch = inverse.every(
    ({ previous, expectedStatusId }) => tasks.get(previous.id)?.statusId === expectedStatusId,
  );
  return session
    .mutate({
      mutationId: uuidv7(now),
      type: UNDO_TASK_DISPOSITION_MUTATION,
      payload: input,
      optimistic: allMatch
        ? inverse.map(({ previous }) => optimisticStatus(previous.id, previous.statusId, now))
        : [],
    })
    .then((ack) => taskBatchUpdateResultSchema.parse(ack.result));
}
