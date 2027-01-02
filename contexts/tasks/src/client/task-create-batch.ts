import type { DescriptionConversionSource } from "@sigo/collab/schema";
import {
  optimisticProjectAutoStart,
  type WorkspaceOptimisticOp,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  CREATE_MANY_TASKS_MUTATION,
  DEFAULT_TASK_STATUSES,
  TASKS_COLLECTION,
  createManyTasksInputSchema,
  createManyTasksResultSchema,
  findTaskStatusByRole,
  orderTaskInsertion,
  leadingManualTaskKey,
  resolveSubTaskDefaults,
  resolveTaskStatus,
  taskSiblings,
  undoCreatedTasksResultSchema,
  type CreateManyTasksResult,
  type CreateTaskBatchItem,
  type TaskRow,
  type UndoCreatedTasksResult,
} from "../contract.ts";
import { taskStatusesCollectionDescriptor, tasksCollectionDescriptor } from "./task-collections.ts";
import { previewTaskLabelIds } from "./task-label-mutations.ts";

export interface CreateTasksOptimisticallyInput {
  readonly conversion?: DescriptionConversionSource;
  readonly tasks: readonly (Omit<CreateTaskBatchItem, "id"> & { readonly id?: string })[];
  readonly mutationId?: string;
  readonly resume?: boolean;
  readonly actorAccountId?: string;
  readonly now?: number;
}

export interface CreateTasksOptimisticallyHandle {
  readonly mutationId: string;
  readonly ids: readonly string[];
  readonly confirmed: Promise<CreateManyTasksResult>;
}

/** Enqueue the whole tree and its optimistic rows as a single persisted operation. */
export function createTasksOptimistically(
  session: WorkspaceSyncSession,
  input: CreateTasksOptimisticallyInput,
): CreateTasksOptimisticallyHandle {
  const now = input.now ?? Date.now();
  const mutationId = input.mutationId ?? uuidv7(now);
  const tasks = input.tasks.map((task) => ({ ...task, id: task.id ?? uuidv7(now) }));
  const collection = session.getCollection(tasksCollectionDescriptor);
  const existing = new Map(collection.list().map((task) => [task.id, task]));
  const batchIds = new Set(tasks.map(({ id }) => id));
  const statuses = session.getCollection(taskStatusesCollectionDescriptor);
  const statusRows = statuses.list();
  const statusById = new Map(statusRows.map((status) => [status.id, status]));
  const defaultStatusId =
    findTaskStatusByRole(statusRows, "new_task")?.id ??
    findTaskStatusByRole(DEFAULT_TASK_STATUSES, "new_task")?.id ??
    "";
  const autoStartedProjects = new Set<string>();
  const optimistic: WorkspaceOptimisticOp[] = [];

  const payloadTasks = tasks.map((task) => {
    const parentTaskId = task.parentTaskId ?? null;
    const parent = parentTaskId === null ? undefined : existing.get(parentTaskId);
    const projectId =
      parentTaskId === null ? (task.projectId ?? null) : (parent?.projectId ?? null);
    const siblings = [...existing.values()].filter((row) => row.parentTaskId === parentTaskId);
    const inherited = parent ? resolveSubTaskDefaults(parent) : undefined;
    const assignee = task.assignee === undefined ? (inherited?.assignee ?? null) : task.assignee;
    const priority = task.priority ?? inherited?.priority ?? "none";
    const statusId = task.statusId ?? defaultStatusId;
    const positioned = parentTaskId === null ? [] : taskSiblings(siblings, parentTaskId);
    const subTaskOrderKey =
      parentTaskId === null
        ? null
        : (orderTaskInsertion(positioned, 1, task.beforeTaskId)?.[0] ??
          orderTaskInsertion(positioned, 1)?.[0] ??
          null);
    const row: TaskRow = {
      id: task.id,
      title: task.title.trim(),
      number: null,
      identifier: null,
      descriptionSource: task.descriptionSource ?? "client",
      descriptionMarkdown: task.descriptionMarkdown ?? "",
      statusId,
      priority,
      assignee,
      dueDate: task.dueDate ?? null,
      parentTaskId,
      projectId,
      outcomeId: parentTaskId === null ? (task.outcomeId ?? null) : (parent?.outcomeId ?? null),
      subTaskOrderKey,
      manualOrderKey: leadingManualTaskKey(
        [...existing.values()].filter((task) => task.deletedAt === null),
      ),
      labelIds: [...previewTaskLabelIds(session, [], { addLabelIds: task.labelIds })],
      createdAt: now,
      updatedAt: now,
      createdBy: input.actorAccountId ?? "",
      deletedAt: null,
      deletedBy: null,
    };
    existing.set(task.id, row);
    optimistic.push({ collection: TASKS_COLLECTION, op: "upsert", item: row });
    if (projectId !== null && resolveTaskStatus(statusId, statusById)?.category === "started") {
      autoStartedProjects.add(projectId);
    }
    return {
      ...task,
      title: row.title,
      priority,
      assignee,
      ...(parent &&
        parent.deletedAt === null &&
        !batchIds.has(parent.id) && {
          parentRecovery: { projectId: parent.projectId },
        }),
    };
  });

  const payload = createManyTasksInputSchema.parse({
    tasks: payloadTasks,
    ...(input.conversion && { conversion: input.conversion }),
  });
  const confirmed = session
    .mutate({
      mutationId,
      resume: input.resume,
      type: CREATE_MANY_TASKS_MUTATION,
      payload,
      optimistic: [
        ...optimistic,
        ...[...autoStartedProjects].flatMap((projectId) =>
          optimisticProjectAutoStart(session, projectId, now),
        ),
      ],
    })
    .then((ack) => createManyTasksResultSchema.parse(ack.result));
  return { mutationId, ids: tasks.map(({ id }) => id), confirmed };
}

/** WorkspaceStore checks the original batch and later edits before deleting anything. */
export function undoCreatedTasks(
  session: WorkspaceSyncSession,
  input: { readonly undoOperationId: string; readonly mutationId?: string },
): Promise<UndoCreatedTasksResult> {
  const { undoOperationId, mutationId = uuidv7() } = input;
  return session
    .mutate({
      mutationId,
      type: CREATE_MANY_TASKS_MUTATION,
      payload: { undoOperationId },
    })
    .then((ack) => undoCreatedTasksResultSchema.parse(ack.result));
}
