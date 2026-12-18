import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";

import {
  WORKSPACE_TASK_STATUS_LIMIT,
  WORKSPACE_TASK_STATUS_LIMIT_MESSAGE,
  createTaskStatusInputSchema,
  isCanonicalTaskStatus,
  leastUsedTaskStatusColor,
  moveTaskStatusInputSchema,
  taskStatusNameKey,
  taskStatusRowSchema,
  updateTaskStatusInputSchema,
  type CreateTaskStatusResult,
  type MoveTaskStatusResult,
  type TaskStatusCategory,
  type TaskStatusRow,
  type UpdateTaskStatusResult,
} from "../contract.ts";
import { readTaskStatuses } from "./task-status-records.ts";
import {
  emitTaskStatusChange,
  insertTaskStatusRow,
  nextTaskStatusCategoryVersion,
  nextTaskStatusVersion,
  parseTaskStatusInput,
  priorTaskStatus,
  updateTaskStatusRow,
  writeTaskStatusCategoryVersion,
  writeTaskStatusUndoReceipt,
  writeTaskStatusVersion,
} from "./task-status-settings-records.ts";

function compareStatusOrder(a: TaskStatusRow, b: TaskStatusRow): number {
  return a.position - b.position || a.id.localeCompare(b.id);
}

function nextPositionInCategory(
  live: readonly TaskStatusRow[],
  category: TaskStatusCategory,
): number {
  const positions = live
    .filter((status) => status.category === category)
    .map(({ position }) => position);
  return positions.length === 0 ? 0 : Math.max(...positions) + 1;
}

export function handleCreateTaskStatus(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): CreateTaskStatusResult {
  const input = parseTaskStatusInput(createTaskStatusInputSchema, raw);
  const statuses = readTaskStatuses(ctx.tx);
  if (statuses.some((status) => status.id === input.id)) {
    throw new WorkspaceStoreError("CONFLICT", "Status ID already exists.");
  }
  const name = input.name;
  const nameKey = taskStatusNameKey(name);
  if (!nameKey) throw new WorkspaceStoreError("INVALID_MUTATION", "Enter a status name.");
  const live = statuses.filter(isCanonicalTaskStatus);
  const existing = live.find((status) => status.nameKey === nameKey);
  const now = ctx.now;
  const actor = ctx.actorAccountId;

  if (existing) {
    // Adding a status whose name a live status already has records the new id as an alias
    // merged into that status and returns the live status, as labels do (ADR-0088).
    const alias = taskStatusRowSchema.parse({
      id: input.id,
      name,
      nameKey,
      description: input.description ?? "",
      color: existing.color,
      category: existing.category,
      position: existing.position,
      roles: [],
      mergedIntoId: existing.id,
      deletedAt: null,
      createdBy: actor,
      updatedBy: actor,
      createdAt: now,
      updatedAt: now,
    });
    insertTaskStatusRow(ctx, alias);
    emitTaskStatusChange(ctx, alias);
    const version = nextTaskStatusVersion(ctx);
    writeTaskStatusVersion(ctx, alias.id, version);
    writeTaskStatusUndoReceipt(ctx, { kind: "create", statusId: alias.id, version });
    return { status: existing };
  }

  if (live.length >= WORKSPACE_TASK_STATUS_LIMIT) {
    throw new WorkspaceStoreError("INVALID_MUTATION", WORKSPACE_TASK_STATUS_LIMIT_MESSAGE);
  }
  const position = input.position ?? nextPositionInCategory(live, input.category);
  const status = taskStatusRowSchema.parse({
    id: input.id,
    name,
    nameKey,
    description: input.description ?? "",
    color: input.color ?? leastUsedTaskStatusColor(statuses),
    category: input.category,
    position,
    roles: [],
    mergedIntoId: null,
    deletedAt: null,
    createdBy: actor,
    updatedBy: actor,
    createdAt: now,
    updatedAt: now,
  });
  insertTaskStatusRow(ctx, status);
  emitTaskStatusChange(ctx, status);
  const version = nextTaskStatusVersion(ctx);
  writeTaskStatusVersion(ctx, status.id, version);
  writeTaskStatusCategoryVersion(ctx, status.category, nextTaskStatusCategoryVersion(ctx));
  writeTaskStatusUndoReceipt(ctx, { kind: "create", statusId: status.id, version });
  return { status };
}

function applyStatusEdit(
  ctx: WorkspaceMutationContext,
  input: {
    readonly id: string;
    readonly name?: string | undefined;
    readonly description?: string | undefined;
    readonly color?: TaskStatusRow["color"] | undefined;
    readonly position?: number | undefined;
  },
): UpdateTaskStatusResult {
  const statuses = readTaskStatuses(ctx.tx);
  const current = statuses.find(
    (status) => status.id === input.id && isCanonicalTaskStatus(status),
  );
  if (!current) throw new WorkspaceStoreError("NOT_FOUND", "This status no longer exists.");
  const live = statuses.filter(isCanonicalTaskStatus);

  const nextName = input.name ?? current.name;
  const nextNameKey = input.name === undefined ? current.nameKey : taskStatusNameKey(nextName);
  if (!nextNameKey) throw new WorkspaceStoreError("INVALID_MUTATION", "Enter a status name.");
  if (input.name !== undefined) {
    const duplicate = live.find(
      (status) => status.id !== current.id && status.nameKey === nextNameKey,
    );
    if (duplicate) {
      throw new WorkspaceStoreError("CONFLICT", `${duplicate.name} already exists.`);
    }
  }
  const nextDescription = input.description ?? current.description;
  const nextColor = input.color ?? current.color;
  const fieldsChanged =
    nextName !== current.name ||
    nextNameKey !== current.nameKey ||
    nextDescription !== current.description ||
    nextColor !== current.color;

  const categoryStatuses = live
    .filter((status) => status.category === current.category)
    .sort(compareStatusOrder);
  const currentIndex = categoryStatuses.findIndex((status) => status.id === current.id);
  let nextOrder = categoryStatuses;
  let moving = false;
  if (input.position !== undefined && categoryStatuses.length > 0) {
    const target = Math.max(0, Math.min(input.position, categoryStatuses.length - 1));
    if (target !== currentIndex) {
      const without = categoryStatuses.filter((status) => status.id !== current.id);
      nextOrder = [...without.slice(0, target), current, ...without.slice(target)];
      moving = true;
    }
  }
  if (!fieldsChanged && !moving) {
    return { status: current, statuses: [current] };
  }

  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const priorRows = (moving ? nextOrder : [current]).map((status) =>
    priorTaskStatus(statusById.get(status.id) ?? status),
  );
  const version = nextTaskStatusVersion(ctx);
  const categoryVersion = moving ? nextTaskStatusCategoryVersion(ctx) : undefined;
  if (moving && categoryVersion !== undefined) {
    writeTaskStatusCategoryVersion(ctx, current.category, categoryVersion);
  }
  const changed: TaskStatusRow[] = [];
  const now = ctx.now;
  const actor = ctx.actorAccountId;
  if (moving) {
    for (const [index, entry] of nextOrder.entries()) {
      const prior = statusById.get(entry.id) ?? entry;
      const isPrimary = entry.id === current.id;
      const next: TaskStatusRow = {
        ...prior,
        ...(isPrimary && {
          name: nextName,
          nameKey: nextNameKey,
          description: nextDescription,
          color: nextColor,
        }),
        position: index,
        updatedBy: actor,
        updatedAt: now,
      };
      updateTaskStatusRow(ctx, next);
      writeTaskStatusVersion(ctx, next.id, version);
      emitTaskStatusChange(ctx, next);
      changed.push(next);
    }
  } else {
    const next: TaskStatusRow = {
      ...current,
      name: nextName,
      nameKey: nextNameKey,
      description: nextDescription,
      color: nextColor,
      updatedBy: actor,
      updatedAt: now,
    };
    updateTaskStatusRow(ctx, next);
    writeTaskStatusVersion(ctx, next.id, version);
    emitTaskStatusChange(ctx, next);
    changed.push(next);
  }
  writeTaskStatusUndoReceipt(ctx, {
    kind: "update",
    rows: priorRows,
    versions: Object.fromEntries(priorRows.map((row) => [row.id, version])),
    ...(moving && categoryVersion !== undefined
      ? { category: current.category, categoryVersion }
      : {}),
  });
  return {
    status: changed.find((status) => status.id === current.id) ?? current,
    statuses: changed,
  };
}

export function handleUpdateTaskStatus(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): UpdateTaskStatusResult {
  const input = parseTaskStatusInput(updateTaskStatusInputSchema, raw);
  return applyStatusEdit(ctx, input);
}

export function handleMoveTaskStatus(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): MoveTaskStatusResult {
  const input = parseTaskStatusInput(moveTaskStatusInputSchema, raw);
  return applyStatusEdit(ctx, input);
}
