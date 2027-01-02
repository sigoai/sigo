import { COMMENT_FOLLOWERS_COLLECTION, followerId } from "@sigo/comments/contract";
import {
  optimisticProjectAutoStart,
  type WorkspaceOptimisticOp,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  assigneeAccountId,
  CREATE_TASK_MUTATION,
  DEFAULT_TASK_STATUSES,
  DELETE_TASK_MUTATION,
  MOVE_TASK_MUTATION,
  RESTORE_TASK_MUTATION,
  TASKS_COLLECTION,
  TASK_LABELS_COLLECTION,
  UPDATE_TASK_MUTATION,
  createTaskResultSchema,
  deleteTaskResultSchema,
  findTaskStatusByRole,
  moveTaskResultSchema,
  orderTaskInsertion,
  leadingManualTaskKey,
  previewTaskMove,
  resolveTaskStatus,
  taskSiblings,
  restoreTaskResultSchema,
  updateTaskResultSchema,
  type DeleteTaskResult,
  type MoveTaskInput,
  type MoveTaskResult,
  type TaskPriority,
  type TaskLabelChanges,
  type TaskRow,
  type TaskAssignee,
} from "../contract.ts";
import { selectTaskSubtree } from "../domain/task-subtree.ts";
import { taskStatusesCollectionDescriptor, tasksCollectionDescriptor } from "./task-collections.ts";
import { optimisticTaskLabelDiff, previewTaskLabelIds } from "./task-label-mutations.ts";

export interface CreateTaskOptimisticallyInput {
  readonly title: string;
  readonly statusId?: string | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly assignee?: TaskAssignee | undefined;
  readonly dueDate?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly outcomeId?: string | null | undefined;
  readonly parentTaskId?: string | null | undefined;
  readonly beforeTaskId?: string | undefined;
  readonly labelIds?: readonly string[] | undefined;
  readonly restoreLabelIds?: readonly string[] | undefined;
  readonly id?: string | undefined;
  readonly mutationId?: string | undefined;
  readonly actorAccountId?: string | undefined;
  readonly now?: number | undefined;
  readonly onQueued?: (() => void) | undefined;
}

export interface CreateTaskOptimisticallyHandle {
  readonly id: string;
  readonly mutationId: string;
  /** Resolves with the server-confirmed Task (including `<KEY>-<number>`) once acknowledged. */
  readonly confirmed: Promise<TaskRow>;
}

/**
 * Inserts a Task into the local replica immediately with a pending number (`number: null`, `identifier: null`),
 * sends `tasks.create` without description markdown (ADR-0060), and backfills the confirmed number once acknowledged.
 */
export function createTaskOptimistically(
  session: WorkspaceSyncSession,
  input: CreateTaskOptimisticallyInput,
): CreateTaskOptimisticallyHandle {
  const now = input.now ?? Date.now();
  const id = input.id ?? uuidv7(now);
  const mutationId = input.mutationId ?? uuidv7(now);
  const trimmedTitle = input.title.trim();
  const statuses = session.getCollection(taskStatusesCollectionDescriptor);
  const statusRows = statuses.list();
  const statusId =
    input.statusId ??
    findTaskStatusByRole(statusRows, "new_task")?.id ??
    findTaskStatusByRole(DEFAULT_TASK_STATUSES, "new_task")?.id ??
    "";

  const dueDate = input.dueDate ?? null;
  const collection = session.getCollection(tasksCollectionDescriptor);
  const parentTaskId = input.parentTaskId ?? null;
  const parent = parentTaskId === null ? undefined : collection.get(parentTaskId);
  const priority = input.priority ?? parent?.priority ?? "none";
  const assignee = input.assignee === undefined ? (parent?.assignee ?? null) : input.assignee;
  const projectId = parentTaskId === null ? (input.projectId ?? null) : (parent?.projectId ?? null);
  const outcomeId = parentTaskId === null ? (input.outcomeId ?? null) : (parent?.outcomeId ?? null);

  const subTaskOrderKey =
    parentTaskId === null
      ? null
      : (orderTaskInsertion(
          taskSiblings(collection.list(), parentTaskId),
          1,
          input.beforeTaskId,
        )?.[0] ??
        orderTaskInsertion(taskSiblings(collection.list(), parentTaskId), 1)?.[0] ??
        null);

  const optimisticTask: TaskRow = {
    id,
    number: null,
    identifier: null,
    title: trimmedTitle,
    statusId,
    priority,
    assignee,
    dueDate,
    descriptionMarkdown: "",
    descriptionSource: "client",
    projectId,
    outcomeId,
    parentTaskId,
    subTaskOrderKey,
    manualOrderKey: leadingManualTaskKey(
      collection.list().filter((task) => task.deletedAt === null),
    ),
    labelIds: [...previewTaskLabelIds(session, [], { addLabelIds: input.labelIds })],
    createdBy: input.actorAccountId ?? "",
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    deletedBy: null,
  };

  const payload: Record<string, unknown> = {
    id,
    title: trimmedTitle,
    ...(input.statusId !== undefined && { statusId: input.statusId }),
    ...(input.priority !== undefined && { priority: input.priority }),
    ...(input.assignee !== undefined && { assignee: input.assignee }),
    ...(input.dueDate !== undefined && { dueDate: input.dueDate }),
    ...(input.projectId !== undefined && { projectId: input.projectId }),
    ...(input.outcomeId !== undefined && { outcomeId: input.outcomeId }),
    ...(input.parentTaskId !== undefined && { parentTaskId: input.parentTaskId }),
    ...(parent && parent.deletedAt === null && { parentRecovery: { projectId: parent.projectId } }),
    ...(input.beforeTaskId !== undefined && { beforeTaskId: input.beforeTaskId }),
    ...(input.labelIds !== undefined && { labelIds: input.labelIds }),
    ...(input.restoreLabelIds !== undefined && { restoreLabelIds: input.restoreLabelIds }),
  };

  const confirmed = session
    .mutate({
      mutationId,
      type: CREATE_TASK_MUTATION,
      onQueued: input.onQueued,
      payload,
      optimistic: [
        ...(input.restoreLabelIds ?? [])
          .filter((id) => optimisticTask.labelIds.includes(id))
          .map((id) => ({
            collection: TASK_LABELS_COLLECTION,
            op: "patch" as const,
            id,
            patch: { archivedAt: null },
          })),
        {
          collection: TASKS_COLLECTION,
          op: "upsert",
          item: optimisticTask,
        },
        // Whoever creates or is assigned a Task follows it. Nobody can have stopped following a new one.
        ...[...new Set([input.actorAccountId, assigneeAccountId(assignee)])].flatMap((accountId) =>
          accountId
            ? [
                {
                  collection: COMMENT_FOLLOWERS_COLLECTION,
                  op: "upsert" as const,
                  item: {
                    id: followerId({ kind: "task", id }, accountId),
                    subject: { kind: "task", id },
                    accountId,
                  },
                },
              ]
            : [],
        ),
        ...(resolveTaskStatus(statusId, new Map(statusRows.map((status) => [status.id, status])))
          ?.category === "started"
          ? optimisticProjectAutoStart(session, projectId, now)
          : []),
      ],
    })
    .then((ack) => createTaskResultSchema.parse(ack.result).task);

  return { id, mutationId, confirmed };
}

export interface UpdateTaskOptimisticallyInput {
  readonly id: string;
  readonly title?: string | undefined;
  readonly statusId?: string | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly assignee?: TaskAssignee | undefined;
  readonly dueDate?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly outcomeId?: string | null | undefined;
  readonly labelOperationId?: string | undefined;
  readonly onLabelChanges?: ((changes: TaskLabelChanges | undefined) => void) | undefined;
  readonly addLabelIds?: readonly string[] | undefined;
  readonly removeLabelIds?: readonly string[] | undefined;
  readonly mutationId?: string | undefined;
  readonly now?: number | undefined;
}

export interface UpdateTaskOptimisticallyHandle {
  readonly mutationId: string;
  readonly confirmed: Promise<TaskRow>;
}

export function optimisticProjectMoves(
  tasks: readonly TaskRow[],
  rootId: string,
  projectId: string | null,
  outcomeId: string | null,
): WorkspaceOptimisticOp[] {
  const childrenByParent = new Map<string, TaskRow[]>();
  for (const task of tasks) {
    if (task.parentTaskId === null) continue;
    const children = childrenByParent.get(task.parentTaskId);
    if (children) children.push(task);
    else childrenByParent.set(task.parentTaskId, [task]);
  }

  const pending = [rootId];
  const visited = new Set<string>();
  const moved = [];
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined || visited.has(id)) continue;
    visited.add(id);
    for (const child of childrenByParent.get(id) ?? []) {
      if (visited.has(child.id)) continue;
      pending.push(child.id);
      if (child.projectId !== projectId || child.outcomeId !== outcomeId) {
        moved.push({
          collection: TASKS_COLLECTION,
          op: "patch" as const,
          id: child.id,
          patch: { projectId, outcomeId },
        });
      }
    }
  }
  return moved;
}

/**
 * Applies a per-field patch optimistically in the same tick and sends ONLY the patched fields to
 * `WorkspaceStore` so concurrent edits to other fields survive under per-field LWW (ADR-0059).
 */
export function updateTaskOptimistically(
  session: WorkspaceSyncSession,
  input: UpdateTaskOptimisticallyInput,
): UpdateTaskOptimisticallyHandle {
  const now = input.now ?? Date.now();
  const mutationId = input.mutationId ?? uuidv7(now);
  const collection = session.getCollection(tasksCollectionDescriptor);
  const current = collection.get(input.id);

  const trimmedTitle = input.title !== undefined ? input.title.trim() : undefined;
  const fields = {
    ...(trimmedTitle !== undefined && { title: trimmedTitle }),
    ...(input.statusId !== undefined && { statusId: input.statusId }),
    ...(input.priority !== undefined && { priority: input.priority }),
    ...(input.assignee !== undefined && { assignee: input.assignee }),
    ...(input.dueDate !== undefined && { dueDate: input.dueDate }),
    ...(input.projectId !== undefined && { projectId: input.projectId }),
    ...(input.outcomeId !== undefined && { outcomeId: input.outcomeId }),
  };
  const payload = {
    id: input.id,
    ...fields,
    ...(input.labelOperationId !== undefined && { labelOperationId: input.labelOperationId }),
    ...(input.addLabelIds !== undefined && { addLabelIds: input.addLabelIds }),
    ...(input.removeLabelIds !== undefined && { removeLabelIds: input.removeLabelIds }),
  };

  let projectId = current?.projectId ?? null;
  if (current?.parentTaskId === null && input.projectId !== undefined) projectId = input.projectId;
  const outcomeId =
    current?.parentTaskId === null && input.outcomeId !== undefined
      ? input.outcomeId
      : current && current.projectId === projectId
        ? current.outcomeId
        : null;
  const placementChanged = current?.projectId !== projectId || current?.outcomeId !== outcomeId;
  const statuses = session.getCollection(taskStatusesCollectionDescriptor);
  const statusById = new Map(statuses.list().map((status) => [status.id, status]));
  const startsTask =
    input.statusId !== undefined &&
    resolveTaskStatus(input.statusId, statusById)?.category === "started" &&
    (current === undefined ||
      resolveTaskStatus(current.statusId, statusById)?.category !== "started");
  const optimistic: WorkspaceOptimisticOp[] | undefined = current
    ? [
        {
          collection: TASKS_COLLECTION,
          op: "patch",
          id: current.id,
          patch: { ...fields, ...(placementChanged && { projectId, outcomeId }), updatedAt: now },
        },
        ...optimisticTaskLabelDiff(session, current, input),
        ...(placementChanged
          ? optimisticProjectMoves(collection.list(), input.id, projectId, outcomeId)
          : []),
        ...(startsTask && current.deletedAt === null
          ? optimisticProjectAutoStart(session, projectId, now)
          : []),
      ]
    : undefined;

  const confirmed = session
    .mutate({
      mutationId,
      type: UPDATE_TASK_MUTATION,
      payload,
      ...(optimistic !== undefined && { optimistic }),
    })
    .then((ack) => {
      const result = updateTaskResultSchema.parse(ack.result);
      input.onLabelChanges?.(result.labelChanges);
      return result.task;
    });

  return { mutationId, confirmed };
}

export function moveTasksOptimistically(
  session: WorkspaceSyncSession,
  input: MoveTaskInput,
  options?: { readonly mutationId?: string; readonly now?: number },
): { readonly mutationId: string; readonly confirmed: Promise<MoveTaskResult> } {
  const now = options?.now ?? Date.now();
  const mutationId = options?.mutationId ?? uuidv7(now);
  const collection = session.getCollection(tasksCollectionDescriptor);
  const optimistic: WorkspaceOptimisticOp[] =
    "ids" in input
      ? [...previewTaskMove(collection.list(), input, now)].map(([id, patch]) => ({
          collection: TASKS_COLLECTION,
          op: "patch",
          id,
          patch,
        }))
      : [];
  const confirmed = session
    .mutate({
      mutationId,
      type: MOVE_TASK_MUTATION,
      payload: input,
      optimistic,
    })
    .then((ack) => moveTaskResultSchema.parse(ack.result));
  return { mutationId, confirmed };
}

/** Soft-deletes a Task optimistically over the sync session. */
export function deleteTaskOptimistically(
  session: WorkspaceSyncSession,
  input: {
    readonly id: string;
    readonly mutationId?: string | undefined;
    readonly subtree?: true | undefined;
  },
): Promise<DeleteTaskResult> {
  const mutationId = input.mutationId ?? uuidv7();
  const collection = session.getCollection(tasksCollectionDescriptor);
  const root = input.subtree ? collection.get(input.id) : undefined;
  const ids = root ? selectTaskSubtree(collection.list(), root).map(({ id }) => id) : [input.id];
  return session
    .mutate({
      mutationId,
      type: DELETE_TASK_MUTATION,
      payload: { id: input.id, ...(input.subtree && { subtree: true }) },
      optimistic: ids.map((id) => ({ collection: TASKS_COLLECTION, op: "delete", id })),
    })
    .then((ack) => deleteTaskResultSchema.parse(ack.result));
}

export interface RestoreTaskOptimisticallyInput {
  readonly id: string;
  readonly optimisticTask?: TaskRow | undefined;
  readonly optimisticTasks?: readonly TaskRow[] | undefined;
  readonly expectedDeleteMutationId?: string | undefined;
  readonly mutationId?: string | undefined;
}

/** Restores a soft-deleted Task within the 30-day restore window, preserving its number. */
export function restoreTaskOptimistically(
  session: WorkspaceSyncSession,
  input: RestoreTaskOptimisticallyInput,
): Promise<TaskRow> {
  const mutationId = input.mutationId ?? uuidv7();
  session.getCollection(tasksCollectionDescriptor);
  const rows = input.optimisticTasks ?? (input.optimisticTask ? [input.optimisticTask] : []);
  const optimistic = rows.map((task) => ({
    collection: TASKS_COLLECTION,
    op: "upsert" as const,
    item: { ...task, deletedAt: null, deletedBy: null } satisfies TaskRow,
  }));

  return session
    .mutate({
      mutationId,
      type: RESTORE_TASK_MUTATION,
      payload: {
        id: input.id,
        ...(input.expectedDeleteMutationId !== undefined && {
          expectedDeleteMutationId: input.expectedDeleteMutationId,
        }),
      },
      optimistic,
    })
    .then((ack) => restoreTaskResultSchema.parse(ack.result).task);
}
