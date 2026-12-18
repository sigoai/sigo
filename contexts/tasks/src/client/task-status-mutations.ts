import type { WorkspaceOptimisticOp, WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  CREATE_TASK_STATUS_MUTATION,
  MOVE_TASK_STATUS_MUTATION,
  MOVE_TASK_STATUS_ROLE_MUTATION,
  TASK_STATUSES_COLLECTION,
  UNDO_TASK_STATUS_MUTATION,
  UNDO_TASK_STATUS_ROLE_MOVE_MUTATION,
  UPDATE_TASK_STATUS_MUTATION,
  createTaskStatusResultSchema,
  isCanonicalTaskStatus,
  leastUsedTaskStatusColor,
  moveTaskStatusInputSchema,
  moveTaskStatusResultSchema,
  moveTaskStatusRoleInputSchema,
  sortTaskStatusRoles,
  taskStatusNameKey,
  taskStatusRoleChangeResultSchema,
  undoTaskStatusResultSchema,
  updateTaskStatusResultSchema,
  updateTaskStatusInputSchema,
  type CreateTaskStatusInput,
  type CreateTaskStatusResult,
  type MoveTaskStatusInput,
  type MoveTaskStatusResult,
  type MoveTaskStatusRoleInput,
  type MoveTaskStatusRoleResult,
  type TaskStatusRow,
  type UndoTaskStatusResult,
  type UndoTaskStatusRoleMoveResult,
  type UpdateTaskStatusInput,
} from "../contract.ts";
import { taskStatusesCollectionDescriptor } from "./task-collections.ts";

export type CreateTaskStatusOptimisticallyInput = Omit<CreateTaskStatusInput, "id"> & {
  readonly id?: string | undefined;
  readonly mutationId?: string | undefined;
  readonly actorAccountId?: string | undefined;
  readonly now?: number | undefined;
};

export interface CreateTaskStatusOptimisticallyHandle {
  readonly id: string;
  readonly mutationId: string;
  readonly status: TaskStatusRow;
  readonly confirmed: Promise<TaskStatusRow>;
}

/** Inserts a status (or a merged alias for an existing same-name status) locally and sends the create. */
export function createTaskStatusOptimistically(
  session: WorkspaceSyncSession,
  input: CreateTaskStatusOptimisticallyInput,
): CreateTaskStatusOptimisticallyHandle {
  const now = input.now ?? Date.now();
  const id = input.id ?? uuidv7(now);
  const mutationId = input.mutationId ?? uuidv7(now);
  const name = input.name.trim();
  const nameKey = taskStatusNameKey(name);
  const statuses = session.getCollection(taskStatusesCollectionDescriptor).list();
  const live = statuses.filter(isCanonicalTaskStatus);
  const existing = live.find((status) => status.nameKey === nameKey);
  const position =
    input.position ??
    (() => {
      const positions = live
        .filter((status) => status.category === input.category)
        .map(({ position: value }) => value);
      return positions.length === 0 ? 0 : Math.max(...positions) + 1;
    })();
  const optimisticRow: TaskStatusRow = {
    id,
    name,
    nameKey,
    description: input.description ?? "",
    color: input.color ?? existing?.color ?? leastUsedTaskStatusColor(statuses),
    category: existing?.category ?? input.category,
    position: existing?.position ?? position,
    roles: [],
    mergedIntoId: existing?.id ?? null,
    deletedAt: null,
    createdBy: input.actorAccountId ?? "",
    updatedBy: input.actorAccountId ?? "",
    createdAt: now,
    updatedAt: now,
  };
  const payload = {
    id,
    name,
    category: input.category,
    ...(input.description !== undefined && { description: input.description }),
    ...(input.color !== undefined && { color: input.color }),
    ...(input.position !== undefined && { position: input.position }),
  };
  const confirmed = session
    .mutate({
      mutationId,
      type: CREATE_TASK_STATUS_MUTATION,
      payload,
      optimistic: [{ collection: TASK_STATUSES_COLLECTION, op: "upsert", item: optimisticRow }],
    })
    .then((ack) => createTaskStatusResultSchema.parse(ack.result).status);
  return { id, mutationId, status: existing ?? optimisticRow, confirmed };
}

export type UpdateTaskStatusOptimisticallyInput = Omit<UpdateTaskStatusInput, "position">;

export interface UpdateTaskStatusOptimisticallyHandle {
  readonly mutationId: string;
  readonly before: TaskStatusRow | undefined;
  readonly confirmed: Promise<TaskStatusRow>;
}

/** Patches name, description, or color locally and sends only the changed fields. */
export function updateTaskStatusOptimistically(
  session: WorkspaceSyncSession,
  rawInput: UpdateTaskStatusOptimisticallyInput,
  actorAccountId: string | null,
): UpdateTaskStatusOptimisticallyHandle {
  const { id, name, description, color } = updateTaskStatusInputSchema.parse(rawInput);
  const now = Date.now();
  const mutationId = uuidv7(now);
  const collection = session.getCollection(taskStatusesCollectionDescriptor);
  const before = collection.get(id);
  const payload = {
    id,
    ...(name !== undefined && { name }),
    ...(description !== undefined && { description }),
    ...(color !== undefined && { color }),
  };
  const optimistic: WorkspaceOptimisticOp[] = before
    ? [
        {
          collection: TASK_STATUSES_COLLECTION,
          op: "patch",
          id,
          patch: {
            ...(name !== undefined && { name, nameKey: taskStatusNameKey(name) }),
            ...(description !== undefined && { description }),
            ...(color !== undefined && { color }),
            ...(actorAccountId !== null && { updatedBy: actorAccountId }),
            updatedAt: now,
          },
        },
      ]
    : [];
  const confirmed = session
    .mutate({
      mutationId,
      type: UPDATE_TASK_STATUS_MUTATION,
      payload,
      optimistic,
    })
    .then((ack) => updateTaskStatusResultSchema.parse(ack.result).status);
  return { mutationId, before, confirmed };
}

export interface MoveTaskStatusOptimisticallyHandle {
  readonly mutationId: string;
  readonly before: readonly TaskStatusRow[];
  readonly confirmed: Promise<TaskStatusRow>;
}

/** Reorders a status inside its category locally and sends the target position. */
export function moveTaskStatusOptimistically(
  session: WorkspaceSyncSession,
  input: MoveTaskStatusInput,
  actorAccountId: string | null,
): MoveTaskStatusOptimisticallyHandle {
  const { id, position } = moveTaskStatusInputSchema.parse(input);
  const now = Date.now();
  const mutationId = uuidv7(now);
  const collection = session.getCollection(taskStatusesCollectionDescriptor);
  const current = collection.get(id);
  const categoryStatuses = collection
    .list()
    .filter(
      (status) =>
        isCanonicalTaskStatus(status) &&
        (current === undefined || status.category === current.category),
    )
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const currentIndex = categoryStatuses.findIndex((status) => status.id === id);
  const optimistic: WorkspaceOptimisticOp[] = [];
  if (current && currentIndex >= 0 && categoryStatuses.length > 0) {
    const target = Math.max(0, Math.min(position, categoryStatuses.length - 1));
    if (target !== currentIndex) {
      const without = categoryStatuses.filter((status) => status.id !== id);
      const nextOrder = [...without.slice(0, target), current, ...without.slice(target)];
      for (const [index, status] of nextOrder.entries()) {
        optimistic.push({
          collection: TASK_STATUSES_COLLECTION,
          op: "patch",
          id: status.id,
          patch: {
            position: index,
            ...(actorAccountId !== null && { updatedBy: actorAccountId }),
            updatedAt: now,
          },
        });
      }
    }
  }
  const confirmed = session
    .mutate({
      mutationId,
      type: MOVE_TASK_STATUS_MUTATION,
      payload: { id, position },
      optimistic,
    })
    .then((ack) => moveTaskStatusResultSchema.parse(ack.result).status);
  return { mutationId, before: categoryStatuses, confirmed };
}

export interface UndoTaskStatusOptimisticallyInput {
  readonly operationId: string;
  readonly mutationId?: string | undefined;
  readonly restore?: readonly TaskStatusRow[] | undefined;
  readonly remove?: readonly string[] | undefined;
}

/** Reverses one status edit, previewing the inverse immediately from the prior rows. */
export function undoTaskStatusOptimistically(
  session: WorkspaceSyncSession,
  input: UndoTaskStatusOptimisticallyInput,
): Promise<UndoTaskStatusResult> {
  const optimistic: WorkspaceOptimisticOp[] = [
    ...(input.remove ?? []).map((id) => ({
      collection: TASK_STATUSES_COLLECTION,
      op: "delete" as const,
      id,
    })),
    ...(input.restore ?? []).map((status) => ({
      collection: TASK_STATUSES_COLLECTION,
      op: "upsert" as const,
      item: status,
    })),
  ];
  return session
    .mutate({
      mutationId: input.mutationId ?? uuidv7(),
      type: UNDO_TASK_STATUS_MUTATION,
      payload: { operationId: input.operationId },
      optimistic,
    })
    .then((ack) => undoTaskStatusResultSchema.parse(ack.result));
}

export interface MoveTaskStatusRoleOptimisticallyInput extends MoveTaskStatusRoleInput {
  readonly mutationId?: string | undefined;
  readonly now?: number | undefined;
}

export interface MoveTaskStatusRoleOptimisticallyHandle {
  readonly mutationId: string;
  readonly before: readonly TaskStatusRow[];
  readonly confirmed: Promise<MoveTaskStatusRoleResult>;
}

/** Moves a status role locally on both affected status rows and sends the role change. */
export function moveTaskStatusRoleOptimistically(
  session: WorkspaceSyncSession,
  rawInput: MoveTaskStatusRoleOptimisticallyInput,
  actorAccountId: string | null,
): MoveTaskStatusRoleOptimisticallyHandle {
  const { role, statusId } = moveTaskStatusRoleInputSchema.parse({
    role: rawInput.role,
    statusId: rawInput.statusId,
  });
  const now = rawInput.now ?? Date.now();
  const mutationId = rawInput.mutationId ?? uuidv7(now);
  const collection = session.getCollection(taskStatusesCollectionDescriptor);
  const statuses = collection.list();
  const from = statuses.find((status) => status.roles.includes(role));
  const to = collection.get(statusId);
  const before =
    from === undefined ? [] : to !== undefined && to.id !== from.id ? [from, to] : [from];
  const optimistic: WorkspaceOptimisticOp[] = [];
  if (from !== undefined && to !== undefined && from.id !== to.id) {
    const meta = {
      ...(actorAccountId !== null && { updatedBy: actorAccountId }),
      updatedAt: now,
    };
    optimistic.push(
      {
        collection: TASK_STATUSES_COLLECTION,
        op: "patch",
        id: from.id,
        patch: {
          roles: sortTaskStatusRoles(from.roles.filter((entry) => entry !== role)),
          ...meta,
        },
      },
      {
        collection: TASK_STATUSES_COLLECTION,
        op: "patch",
        id: to.id,
        patch: { roles: sortTaskStatusRoles([...to.roles, role]), ...meta },
      },
    );
  }
  const confirmed = session
    .mutate({
      mutationId,
      type: MOVE_TASK_STATUS_ROLE_MUTATION,
      payload: { role, statusId },
      optimistic,
    })
    .then((ack) => taskStatusRoleChangeResultSchema.parse(ack.result));
  return { mutationId, before, confirmed };
}

export interface UndoTaskStatusRoleMoveOptimisticallyInput {
  readonly operationId: string;
  readonly mutationId?: string | undefined;
  readonly restore?: readonly TaskStatusRow[] | undefined;
}

/** Reverses one role move, previewing the prior status rows immediately. */
export function undoTaskStatusRoleMoveOptimistically(
  session: WorkspaceSyncSession,
  input: UndoTaskStatusRoleMoveOptimisticallyInput,
): Promise<UndoTaskStatusRoleMoveResult> {
  const optimistic: WorkspaceOptimisticOp[] = (input.restore ?? []).map((status) => ({
    collection: TASK_STATUSES_COLLECTION,
    op: "upsert",
    item: status,
  }));
  return session
    .mutate({
      mutationId: input.mutationId ?? uuidv7(),
      type: UNDO_TASK_STATUS_ROLE_MOVE_MUTATION,
      payload: { operationId: input.operationId },
      optimistic,
    })
    .then((ack) => taskStatusRoleChangeResultSchema.parse(ack.result));
}

export type { CreateTaskStatusResult, MoveTaskStatusResult, UpdateTaskStatusInput };
