import {
  defineWorkspaceCollection,
  optimisticProjectAutoStart,
  type WorkspaceOptimisticOp,
  type WorkspaceSyncCollectionDescriptor,
  type WorkspaceSyncCollectionEntry,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  CREATE_TASK_MUTATION,
  DEFAULT_NEW_TASK_STATUS_ID,
  DELETE_TASK_MUTATION,
  GET_DELETED_TASK_INFO_QUERY,
  LIST_PROJECT_TASK_COMPLETIONS_QUERY,
  LIST_TASK_EVENTS_QUERY,
  RESTORE_TASK_MUTATION,
  TASKS_COLLECTION,
  TASK_COMPLETIONS_COLLECTION,
  TASKS_RESOLVE_PATH,
  TASK_STATUSES_COLLECTION,
  UPDATE_TASK_MUTATION,
  createTaskResultSchema,
  deleteTaskResultSchema,
  deletedTaskConflictDataSchema,
  getDeletedTaskInfoResultSchema,
  listProjectTaskCompletionsResultSchema,
  listTaskEventsResultSchema,
  resolvedTaskSchema,
  restoreTaskResultSchema,
  taskRowSchema,
  taskCompletionSchema,
  taskStatusRowSchema,
  updateTaskResultSchema,
  type DeleteTaskResult,
  type DeletedTaskConflictData,
  type DeletedTaskInfo,
  type GetDeletedTaskInfoInput,
  type ResolvedTask,
  type ProjectTaskCompletion,
  type TaskEvent,
  type TaskCompletion,
  type TaskPriority,
  type TaskRow,
  type TaskStatusRow,
} from "./contract.ts";

// React-free client helpers for Workspace Tasks over `@sigo/workspaces/client` (SIGO-652).

function isValidTaskPriority(value: unknown): value is TaskPriority {
  return (
    value === "none" ||
    value === "urgent" ||
    value === "high" ||
    value === "medium" ||
    value === "low"
  );
}

function isValidDescriptionSource(value: unknown): value is TaskRow["descriptionSource"] {
  return value === "client" || value === "markdown";
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isNullableInt(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isInteger(value));
}

function fastParseTaskRow(raw: unknown): TaskRow | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const id: unknown = Reflect.get(raw, "id");
  const number: unknown = Reflect.get(raw, "number");
  const identifier: unknown = Reflect.get(raw, "identifier");
  const title: unknown = Reflect.get(raw, "title");
  const statusId: unknown = Reflect.get(raw, "statusId");
  const priority: unknown = Reflect.get(raw, "priority");
  const ownerId: unknown = Reflect.get(raw, "ownerId");
  const dueDate: unknown = Reflect.get(raw, "dueDate");
  const descriptionMarkdown: unknown = Reflect.get(raw, "descriptionMarkdown");
  const descriptionSource: unknown = Reflect.get(raw, "descriptionSource");
  const projectId: unknown = Reflect.get(raw, "projectId");
  const parentTaskId: unknown = Reflect.get(raw, "parentTaskId");
  const createdBy: unknown = Reflect.get(raw, "createdBy");
  const createdAt: unknown = Reflect.get(raw, "createdAt");
  const updatedAt: unknown = Reflect.get(raw, "updatedAt");
  const deletedAt: unknown = Reflect.get(raw, "deletedAt");
  const deletedBy: unknown = Reflect.get(raw, "deletedBy");

  if (
    typeof id !== "string" ||
    id.length === 0 ||
    !(number === null || (typeof number === "number" && Number.isInteger(number) && number > 0)) ||
    !isNullableString(identifier) ||
    typeof title !== "string" ||
    typeof statusId !== "string" ||
    statusId.length === 0 ||
    !isValidTaskPriority(priority) ||
    !isNullableString(ownerId) ||
    !(dueDate === null || (typeof dueDate === "string" && dueDate.length === 10)) ||
    typeof descriptionMarkdown !== "string" ||
    !isValidDescriptionSource(descriptionSource) ||
    !isNullableString(projectId) ||
    !isNullableString(parentTaskId) ||
    typeof createdBy !== "string" ||
    typeof createdAt !== "number" ||
    !Number.isInteger(createdAt) ||
    typeof updatedAt !== "number" ||
    !Number.isInteger(updatedAt) ||
    !isNullableInt(deletedAt) ||
    !isNullableString(deletedBy)
  ) {
    return undefined;
  }

  return {
    id,
    number,
    identifier,
    title,
    statusId,
    priority,
    ownerId,
    dueDate,
    descriptionMarkdown,
    descriptionSource,
    projectId,
    parentTaskId,
    createdBy,
    createdAt,
    updatedAt,
    deletedAt,
    deletedBy,
  };
}

export const tasksCollectionDescriptor: WorkspaceSyncCollectionDescriptor<TaskRow> =
  defineWorkspaceCollection({
    name: TASKS_COLLECTION,
    schema: taskRowSchema,
    getKey: (task) => task.id,
    fastParse: fastParseTaskRow,
  });

export const taskStatusesCollectionDescriptor: WorkspaceSyncCollectionDescriptor<TaskStatusRow> =
  defineWorkspaceCollection({
    name: TASK_STATUSES_COLLECTION,
    schema: taskStatusRowSchema,
    getKey: (status) => status.id,
  });

export const taskCompletionsCollectionDescriptor: WorkspaceSyncCollectionDescriptor<TaskCompletion> =
  defineWorkspaceCollection({
    name: TASK_COMPLETIONS_COLLECTION,
    schema: taskCompletionSchema,
    getKey: (event) => event.id,
  });

/** Convenience list of all sync collections owned by `@sigo/tasks` for `openWorkspaceSyncSession`. */
export const TASK_SYNC_COLLECTIONS: readonly WorkspaceSyncCollectionEntry[] = [
  taskStatusesCollectionDescriptor,
  tasksCollectionDescriptor,
  taskCompletionsCollectionDescriptor,
];

export interface CreateTaskOptimisticallyInput {
  readonly title: string;
  readonly statusId?: string | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly ownerId?: string | null | undefined;
  readonly dueDate?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly parentTaskId?: string | null | undefined;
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
  const statusId =
    input.statusId ??
    statuses.list().find((status) => status.isDefault)?.id ??
    DEFAULT_NEW_TASK_STATUS_ID;
  const priority = input.priority ?? "none";
  const ownerId = input.ownerId ?? null;
  const dueDate = input.dueDate ?? null;
  const collection = session.getCollection(tasksCollectionDescriptor);
  const parentTaskId = input.parentTaskId ?? null;
  const projectId =
    parentTaskId === null
      ? (input.projectId ?? null)
      : (collection.get(parentTaskId)?.projectId ?? null);

  const optimisticTask: TaskRow = {
    id,
    number: null,
    identifier: null,
    title: trimmedTitle,
    statusId,
    priority,
    ownerId,
    dueDate,
    descriptionMarkdown: "",
    descriptionSource: "client",
    projectId,
    parentTaskId,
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
    ...(input.ownerId !== undefined && { ownerId: input.ownerId }),
    ...(input.dueDate !== undefined && { dueDate: input.dueDate }),
    ...(input.projectId !== undefined && { projectId: input.projectId }),
    ...(input.parentTaskId !== undefined && { parentTaskId: input.parentTaskId }),
  };

  const confirmed = session
    .mutate({
      mutationId,
      type: CREATE_TASK_MUTATION,
      payload,
      optimistic: [
        {
          collection: TASKS_COLLECTION,
          op: "upsert",
          item: optimisticTask,
        },
        ...(statuses.get(statusId)?.category === "started"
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
  readonly ownerId?: string | null | undefined;
  readonly dueDate?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly parentTaskId?: string | null | undefined;
  readonly mutationId?: string | undefined;
  readonly now?: number | undefined;
}

export interface UpdateTaskOptimisticallyHandle {
  readonly mutationId: string;
  readonly confirmed: Promise<TaskRow>;
}

function optimisticProjectMoves(
  tasks: readonly TaskRow[],
  rootId: string,
  projectId: string | null,
) {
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
      if (child.projectId !== projectId) {
        moved.push({
          collection: TASKS_COLLECTION,
          op: "upsert" as const,
          item: { ...child, projectId },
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
  const payload: Record<string, unknown> = {
    id: input.id,
    ...(trimmedTitle !== undefined && { title: trimmedTitle }),
    ...(input.statusId !== undefined && { statusId: input.statusId }),
    ...(input.priority !== undefined && { priority: input.priority }),
    ...(input.ownerId !== undefined && { ownerId: input.ownerId }),
    ...(input.dueDate !== undefined && { dueDate: input.dueDate }),
    ...(input.projectId !== undefined && { projectId: input.projectId }),
    ...(input.parentTaskId !== undefined && { parentTaskId: input.parentTaskId }),
  };

  const parentTaskId =
    input.parentTaskId === undefined ? current?.parentTaskId : input.parentTaskId;
  let projectId = current?.projectId ?? null;
  if (parentTaskId === null && input.projectId !== undefined) projectId = input.projectId;
  if (input.parentTaskId) projectId = collection.get(input.parentTaskId)?.projectId ?? null;
  const statuses = session.getCollection(taskStatusesCollectionDescriptor);
  const startsTask =
    input.statusId !== undefined &&
    statuses.get(input.statusId)?.category === "started" &&
    (current && statuses.get(current.statusId)?.category) !== "started";
  const optimistic: WorkspaceOptimisticOp[] | undefined = current
    ? [
        {
          collection: TASKS_COLLECTION,
          op: "upsert" as const,
          item: {
            ...current,
            ...(trimmedTitle !== undefined && { title: trimmedTitle }),
            ...(input.statusId !== undefined && { statusId: input.statusId }),
            ...(input.priority !== undefined && { priority: input.priority }),
            ...(input.ownerId !== undefined && { ownerId: input.ownerId }),
            ...(input.dueDate !== undefined && { dueDate: input.dueDate }),
            ...(input.parentTaskId !== undefined && { parentTaskId: input.parentTaskId }),
            projectId,
            updatedAt: now,
          } satisfies TaskRow,
        },
        ...(current.projectId !== projectId
          ? optimisticProjectMoves(collection.list(), input.id, projectId)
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
    .then((ack) => updateTaskResultSchema.parse(ack.result).task);

  return { mutationId, confirmed };
}

/** Soft-deletes a Task optimistically over the sync session. */
export function deleteTaskOptimistically(
  session: WorkspaceSyncSession,
  input: { readonly id: string; readonly mutationId?: string | undefined },
): Promise<DeleteTaskResult> {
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
    .then((ack) => deleteTaskResultSchema.parse(ack.result));
}

export interface RestoreTaskOptimisticallyInput {
  readonly id: string;
  readonly optimisticTask?: TaskRow | undefined;
  readonly mutationId?: string | undefined;
}

/** Restores a soft-deleted Task within the 30-day restore window, preserving its number. */
export function restoreTaskOptimistically(
  session: WorkspaceSyncSession,
  input: RestoreTaskOptimisticallyInput,
): Promise<TaskRow> {
  const mutationId = input.mutationId ?? uuidv7();
  session.getCollection(tasksCollectionDescriptor);
  const optimistic =
    input.optimisticTask !== undefined
      ? [
          {
            collection: TASKS_COLLECTION,
            op: "upsert" as const,
            item: {
              ...input.optimisticTask,
              deletedAt: null,
              deletedBy: null,
            } satisfies TaskRow,
          },
        ]
      : undefined;

  return session
    .mutate({
      mutationId,
      type: RESTORE_TASK_MUTATION,
      payload: { id: input.id },
      ...(optimistic !== undefined && { optimistic }),
    })
    .then((ack) => restoreTaskResultSchema.parse(ack.result).task);
}

/** Fetches the Activity system event timeline for one Task on demand. */
export async function listTaskEvents(
  session: WorkspaceSyncSession,
  taskId: string,
): Promise<readonly TaskEvent[]> {
  const raw = await session.query({
    type: LIST_TASK_EVENTS_QUERY,
    payload: { taskId },
  });
  return listTaskEventsResultSchema.parse(raw).events;
}

/** Lists completed Task events for the current members of a Project. */
export async function listProjectTaskCompletions(
  session: WorkspaceSyncSession,
  projectId: string,
): Promise<readonly ProjectTaskCompletion[]> {
  const raw = await session.query({
    type: LIST_PROJECT_TASK_COMPLETIONS_QUERY,
    payload: { projectId },
  });
  return listProjectTaskCompletionsResultSchema.parse(raw).events;
}

/** Fetches deleted Task metadata (`<KEY>-<number> was deleted`, deleter, deadline, `canRestore`). */
export async function getDeletedTaskInfo(
  session: WorkspaceSyncSession,
  input: GetDeletedTaskInfoInput,
): Promise<DeletedTaskInfo> {
  const raw = await session.query({
    type: GET_DELETED_TASK_INFO_QUERY,
    payload: input,
  });
  return getDeletedTaskInfoResultSchema.parse(raw).deletedInfo;
}

export interface ResolveTaskByIdentifierOptions {
  readonly serviceOrigin: string;
  readonly getToken: () => string | Promise<string>;
  readonly identifier: string;
  readonly workspaceId?: string | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

/**
 * Resolves a Task identifier (`PAY-41` or former key `OLD-41`) via D1 key aliases + target `WorkspaceStore`.
 * Returns `null` for unknown Tasks, nonexistent Workspaces, and non-members alike.
 */
export async function resolveTaskByIdentifier(
  options: ResolveTaskByIdentifierOptions,
): Promise<ResolvedTask | null> {
  const token = await options.getToken();
  const url = new URL(TASKS_RESOLVE_PATH, options.serviceOrigin);
  url.searchParams.set("identifier", options.identifier);
  if (options.workspaceId !== undefined) {
    url.searchParams.set("workspaceId", options.workspaceId);
  }
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const response = await fetchImpl(url.href, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Failed to resolve Task identifier (${String(response.status)})`);
  }
  const body: unknown = await response.json();
  return resolvedTaskSchema.parse(body);
}

/**
 * Extracts structured deleted-Task conflict metadata from a rejected mutation error
 * (so UI can report `"PAY-41 was deleted by Mei"` without fragile string matching).
 */
export function parseDeletedTaskConflict(error: unknown): DeletedTaskConflictData | null {
  if (!error || typeof error !== "object") return null;
  const data = "data" in error ? error.data : undefined;
  const parsed = deletedTaskConflictDataSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

export {
  searchWorkspaceTasks,
  TaskSearchError,
  type SearchWorkspaceTasksOptions,
} from "./task-search-client.ts";
