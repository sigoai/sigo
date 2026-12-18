import type { WorkspaceOptimisticOp, WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  DELETE_TASK_STATUS_MUTATION,
  TASK_STATUSES_COLLECTION,
  UNDO_TASK_STATUS_DELETE_MUTATION,
  deleteTaskStatusResultSchema,
  sortTaskStatusRoles,
  undoTaskStatusDeleteResultSchema,
  type DeleteTaskStatusInput,
  type DeleteTaskStatusResult,
  type TaskStatusRow,
  type UndoTaskStatusDeleteResult,
} from "../contract.ts";
import { taskStatusesCollectionDescriptor } from "./task-collections.ts";

export type DeleteTaskStatusOptimisticallyInput = DeleteTaskStatusInput & {
  readonly mutationId?: string | undefined;
  readonly actorAccountId?: string | null | undefined;
  readonly now?: number | undefined;
};

export interface DeleteTaskStatusOptimisticallyHandle {
  readonly mutationId: string;
  readonly before: TaskStatusRow | undefined;
  readonly beforeTarget: TaskStatusRow | undefined;
  readonly confirmed: Promise<DeleteTaskStatusResult>;
}

/** Deletes a status (merging it into targetId, or directly when no target is needed) locally and sends the delete. */
export function deleteTaskStatusOptimistically(
  session: WorkspaceSyncSession,
  input: DeleteTaskStatusOptimisticallyInput,
): DeleteTaskStatusOptimisticallyHandle {
  const now = input.now ?? Date.now();
  const mutationId = input.mutationId ?? uuidv7(now);
  const collection = session.getCollection(taskStatusesCollectionDescriptor);
  const before = collection.get(input.id);
  const beforeTarget = input.targetId === undefined ? undefined : collection.get(input.targetId);
  const optimistic: WorkspaceOptimisticOp[] = [];
  if (before) {
    const actorMeta = input.actorAccountId == null ? {} : { updatedBy: input.actorAccountId };
    optimistic.push({
      collection: TASK_STATUSES_COLLECTION,
      op: "upsert",
      item: {
        ...before,
        roles: [],
        mergedIntoId: input.targetId ?? null,
        deletedAt: now,
        ...actorMeta,
        updatedAt: now,
      },
    });
    if (beforeTarget && beforeTarget.id !== before.id) {
      optimistic.push({
        collection: TASK_STATUSES_COLLECTION,
        op: "patch",
        id: beforeTarget.id,
        patch: {
          roles: sortTaskStatusRoles([...beforeTarget.roles, ...before.roles]),
          ...actorMeta,
          updatedAt: now,
        },
      });
    }
  }
  const payload = {
    id: input.id,
    ...(input.targetId !== undefined && { targetId: input.targetId }),
  };
  const confirmed = session
    .mutate({
      mutationId,
      type: DELETE_TASK_STATUS_MUTATION,
      payload,
      optimistic,
    })
    .then((ack) => deleteTaskStatusResultSchema.parse(ack.result));
  return { mutationId, before, beforeTarget, confirmed };
}

export interface UndoTaskStatusDeleteOptimisticallyInput {
  readonly operationId: string;
  readonly mutationId?: string | undefined;
  readonly restore?: TaskStatusRow | undefined;
  readonly restoreTarget?: TaskStatusRow | undefined;
}

/** Reverses one status delete, previewing the prior status and target rows immediately. */
export function undoTaskStatusDeleteOptimistically(
  session: WorkspaceSyncSession,
  input: UndoTaskStatusDeleteOptimisticallyInput,
): Promise<UndoTaskStatusDeleteResult> {
  const optimistic: WorkspaceOptimisticOp[] = [
    ...(input.restore
      ? [{ collection: TASK_STATUSES_COLLECTION, op: "upsert" as const, item: input.restore }]
      : []),
    ...(input.restoreTarget
      ? [{ collection: TASK_STATUSES_COLLECTION, op: "upsert" as const, item: input.restoreTarget }]
      : []),
  ];
  return session
    .mutate({
      mutationId: input.mutationId ?? uuidv7(),
      type: UNDO_TASK_STATUS_DELETE_MUTATION,
      payload: { operationId: input.operationId },
      optimistic,
    })
    .then((ack) => undoTaskStatusDeleteResultSchema.parse(ack.result));
}
