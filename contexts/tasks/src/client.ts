import {
  defineWorkspaceCollection,
  type WorkspaceSyncCollectionDescriptor,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  TASKS_COLLECTION,
  createTaskResultSchema,
  taskRowSchema,
  type TaskRow,
} from "./contract.ts";

// Client helpers for the tracer-bullet Tasks collection over `@sigo/workspaces/client`.

export const tasksCollectionDescriptor: WorkspaceSyncCollectionDescriptor<TaskRow> =
  defineWorkspaceCollection({
    name: TASKS_COLLECTION,
    schema: taskRowSchema,
    getKey: (task) => task.id,
  });

export interface CreateTaskOptimisticallyInput {
  readonly title: string;
  readonly id?: string | undefined;
  readonly mutationId?: string | undefined;
  readonly actorAccountId?: string | undefined;
  readonly now?: number | undefined;
}

export interface CreateTaskOptimisticallyHandle {
  readonly id: string;
  readonly mutationId: string;
  /** Resolves with the server-confirmed Task (including `<KEY>-<number>`) once acknowledged. */
  readonly confirmed: Promise<TaskRow>;
}

/**
 * Inserts a Task into the local replica immediately with a pending number (`number: null`, `identifier: null`),
 * sends `tasks.create` over the sync session, and backfills the server-assigned number once confirmed.
 */
export function createTaskOptimistically(
  session: WorkspaceSyncSession,
  input: CreateTaskOptimisticallyInput,
): CreateTaskOptimisticallyHandle {
  const now = input.now ?? Date.now();
  const id = input.id ?? uuidv7(now);
  const mutationId = input.mutationId ?? uuidv7(now);
  const trimmedTitle = input.title.trim();

  const optimisticTask: TaskRow = {
    id,
    number: null,
    identifier: null,
    title: trimmedTitle,
    createdBy: input.actorAccountId ?? "",
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };

  // Ensure the tasks collection is registered before mutating.
  session.getCollection(tasksCollectionDescriptor);

  const confirmed = session
    .mutate({
      mutationId,
      type: CREATE_TASK_MUTATION,
      payload: { id, title: trimmedTitle },
      optimistic: [
        {
          collection: TASKS_COLLECTION,
          op: "upsert",
          item: optimisticTask,
        },
      ],
    })
    .then((ack) => createTaskResultSchema.parse(ack.result).task);

  return { id, mutationId, confirmed };
}

/** Soft-deletes a Task optimistically over the sync session. */
export function deleteTaskOptimistically(
  session: WorkspaceSyncSession,
  input: { readonly id: string; readonly mutationId?: string | undefined },
): Promise<void> {
  const mutationId = input.mutationId ?? uuidv7();
  session.getCollection(tasksCollectionDescriptor);
  return session
    .mutate({
      mutationId,
      type: DELETE_TASK_MUTATION,
      payload: { id: input.id },
      optimistic: [
        {
          collection: TASKS_COLLECTION,
          op: "delete",
          id: input.id,
        },
      ],
    })
    .then(() => undefined);
}
