import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  TASK_CATEGORY_LABELS,
  TASK_STATUS_ROLE_LABELS,
  TASK_STATUS_ROLE_WHY,
  WORKSPACE_TASK_STATUS_LIMIT,
  WORKSPACE_TASK_STATUS_LIMIT_MESSAGE,
  deleteTaskStatusInputSchema,
  isCanonicalTaskStatus,
  isTaskStatusRoleAllowedInCategory,
  resolveTaskStatus,
  sortTaskStatusRoles,
  undoTaskStatusDeleteInputSchema,
  type DeleteTaskStatusResult,
  type TaskStatusRow,
  type UndoTaskStatusDeleteResult,
} from "../contract.ts";
import {
  deleteTaskStatusDeletion,
  markTaskStatusDeleteUndone,
  readTaskStatusDeleteUndoReceipt,
  writeTaskStatusDeleteUndoReceipt,
  writeTaskStatusDeletion,
} from "./task-status-delete-records.ts";
import { readTaskStatuses, readTaskStatusRoleStatusId } from "./task-status-records.ts";
import {
  emitTaskStatusChange,
  nextTaskStatusCategoryVersion,
  nextTaskStatusRoleVersion,
  nextTaskStatusVersion,
  parseTaskStatusInput,
  readTaskStatusRoleMove,
  updateTaskStatusRow,
  writeTaskStatusCategoryVersion,
  writeTaskStatusRoleMove,
  writeTaskStatusVersion,
} from "./task-status-settings-records.ts";

// Deleting a Workspace status merges it into another live status in one transaction: sets
// deleted_at and merged_into_id, moves its roles to the target, and leaves Task rows and events
// untouched (ADR-0088, Design Decision 0154). The target keeps open/closed consistency, can hold
// every role, and never creates a chain cycle. Undo restores the status and its roles, refusing
// when a role moved since or the target/name changed.

const taskStatusRowReferenceSchema = z.object({ statusId: z.string() });

function countTasksResolvingTo(
  ctx: WorkspaceMutationContext,
  sourceId: string,
  statusById: ReadonlyMap<string, TaskStatusRow>,
): number {
  const rows = ctx.tx
    .all("SELECT status_id AS statusId FROM tasks WHERE deleted_at IS NULL")
    .map((raw) => taskStatusRowReferenceSchema.parse(raw));
  return rows.filter(({ statusId }) => resolveTaskStatus(statusId, statusById)?.id === sourceId)
    .length;
}

function isOpenCategory(category: TaskStatusRow["category"]): boolean {
  return category === "backlog" || category === "unstarted" || category === "started";
}

function assertMergeTarget(
  source: TaskStatusRow,
  target: TaskStatusRow,
  statusById: ReadonlyMap<string, TaskStatusRow>,
): void {
  if (source.id === target.id) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "A status cannot merge into itself.");
  }
  const visited = new Set<string>();
  let cursor: TaskStatusRow | undefined = target;
  while (cursor) {
    if (cursor.id === source.id) {
      throw new WorkspaceStoreError("INVALID_MUTATION", "A status cannot merge into itself.");
    }
    if (visited.has(cursor.id)) {
      throw new WorkspaceStoreError("INVALID_MUTATION", "Choose another status to merge into.");
    }
    visited.add(cursor.id);
    cursor = cursor.mergedIntoId === null ? undefined : statusById.get(cursor.mergedIntoId);
  }
  if (!isCanonicalTaskStatus(target)) {
    throw new WorkspaceStoreError("NOT_FOUND", "This status no longer exists.");
  }
  if (isOpenCategory(source.category)) {
    if (!isOpenCategory(target.category)) {
      throw new WorkspaceStoreError(
        "INVALID_MUTATION",
        `A ${TASK_CATEGORY_LABELS[source.category]} status can only merge into an open status.`,
      );
    }
  } else if (target.category !== source.category) {
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      `A ${TASK_CATEGORY_LABELS[source.category]} status can only merge into a ${TASK_CATEGORY_LABELS[source.category]} status.`,
    );
  }
  for (const role of source.roles) {
    if (!isTaskStatusRoleAllowedInCategory(role, target.category)) {
      throw new WorkspaceStoreError("INVALID_MUTATION", TASK_STATUS_ROLE_WHY[role]);
    }
  }
}

function actorDisplayName(ctx: WorkspaceMutationContext): string | null {
  return ctx.actorName ?? ctx.getMember(ctx.actorAccountId)?.name ?? null;
}

export function handleDeleteTaskStatus(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): DeleteTaskStatusResult {
  const input = parseTaskStatusInput(deleteTaskStatusInputSchema, raw);
  const statuses = readTaskStatuses(ctx.tx);
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const source = statusById.get(input.id);
  if (!source || !isCanonicalTaskStatus(source)) {
    throw new WorkspaceStoreError("NOT_FOUND", "This status no longer exists.");
  }
  const target = input.targetId === undefined ? undefined : statusById.get(input.targetId);
  if (input.targetId !== undefined && target) {
    assertMergeTarget(source, target, statusById);
  } else if (input.targetId !== undefined) {
    throw new WorkspaceStoreError("NOT_FOUND", "This status no longer exists.");
  }

  const roles = sortTaskStatusRoles(source.roles);
  const taskCount = countTasksResolvingTo(ctx, source.id, statusById);
  if (target === undefined) {
    if (roles.length > 0 || taskCount > 0) {
      const subject =
        roles.length > 0 && taskCount > 0
          ? "its Tasks and roles"
          : roles.length > 0
            ? "its roles"
            : "its Tasks";
      throw new WorkspaceStoreError("INVALID_MUTATION", `Choose where to move ${subject}.`);
    }
  }

  const now = ctx.now;
  const actor = ctx.actorAccountId;
  const roleVersion =
    target !== undefined && roles.length > 0 ? nextTaskStatusRoleVersion(ctx) : null;
  if (target !== undefined && roles.length > 0) {
    ctx.tx.run(
      "UPDATE task_status_roles SET status_id = ? WHERE status_id = ?",
      target.id,
      source.id,
    );
    for (const role of roles) {
      writeTaskStatusRoleMove(ctx, {
        role,
        version: roleVersion ?? 0,
        actorId: actor,
        actorName: ctx.actorName,
      });
    }
  }
  const deleted: TaskStatusRow = {
    ...source,
    roles: [],
    mergedIntoId: target?.id ?? null,
    deletedAt: now,
    updatedBy: actor,
    updatedAt: now,
  };
  const targetChanged = target !== undefined && roles.length > 0;
  const nextTarget: TaskStatusRow | undefined =
    target === undefined
      ? undefined
      : targetChanged
        ? {
            ...target,
            roles: sortTaskStatusRoles([...target.roles, ...roles]),
            updatedBy: actor,
            updatedAt: now,
          }
        : target;
  updateTaskStatusRow(ctx, deleted);
  if (nextTarget && targetChanged) updateTaskStatusRow(ctx, nextTarget);
  writeTaskStatusVersion(ctx, deleted.id, nextTaskStatusVersion(ctx));
  if (nextTarget && targetChanged) {
    writeTaskStatusVersion(ctx, nextTarget.id, nextTaskStatusVersion(ctx));
  }
  writeTaskStatusCategoryVersion(ctx, source.category, nextTaskStatusCategoryVersion(ctx));
  writeTaskStatusDeletion(ctx, {
    statusId: source.id,
    targetStatusId: target?.id ?? null,
    actorName: actorDisplayName(ctx),
  });
  writeTaskStatusDeleteUndoReceipt(ctx, {
    statusId: source.id,
    targetId: target?.id ?? null,
    roles,
    roleVersion,
  });
  emitTaskStatusChange(ctx, deleted);
  if (nextTarget && targetChanged) emitTaskStatusChange(ctx, nextTarget);
  return {
    status: deleted,
    ...(nextTarget !== undefined && { target: nextTarget }),
    taskCount,
  };
}

function refuseDeleteUndo(reason: string): never {
  throw new WorkspaceStoreError("CONFLICT", reason);
}

export function handleUndoTaskStatusDelete(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): UndoTaskStatusDeleteResult {
  const { operationId } = parseTaskStatusInput(undoTaskStatusDeleteInputSchema, raw);
  const stored = readTaskStatusDeleteUndoReceipt(ctx, operationId);
  if (!stored) {
    refuseDeleteUndo("This status deletion is no longer available to undo.");
  }
  if (stored.undone !== 0) {
    refuseDeleteUndo("This status deletion was already undone.");
  }
  const { receipt } = stored;
  const statuses = readTaskStatuses(ctx.tx);
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const source = statusById.get(receipt.statusId);
  if (!source || source.deletedAt === null || source.mergedIntoId !== receipt.targetId) {
    refuseDeleteUndo("The status changed after you deleted it. Nothing changed.");
  }
  const target = receipt.targetId === null ? undefined : statusById.get(receipt.targetId);
  if (receipt.targetId !== null && (!target || !isCanonicalTaskStatus(target))) {
    refuseDeleteUndo("The status you deleted it into is unavailable. Nothing changed.");
  }
  const live = statuses.filter(isCanonicalTaskStatus);
  const duplicate = live.find(
    (status) => status.id !== source.id && status.nameKey === source.nameKey,
  );
  if (duplicate) {
    refuseDeleteUndo(`Another status is named ${duplicate.name} now. Nothing changed.`);
  }
  if (live.length >= WORKSPACE_TASK_STATUS_LIMIT) {
    refuseDeleteUndo(`${WORKSPACE_TASK_STATUS_LIMIT_MESSAGE} Nothing was changed.`);
  }
  const roles = sortTaskStatusRoles(receipt.roles);
  if (roles.length > 0 && (target === undefined || receipt.roleVersion === null)) {
    refuseDeleteUndo("The status roles changed after you deleted it. Nothing changed.");
  }
  if (target !== undefined && receipt.roleVersion !== null) {
    for (const role of roles) {
      const holderId = readTaskStatusRoleStatusId(ctx.tx, role);
      const latestMove = readTaskStatusRoleMove(ctx, role);
      if (holderId !== target.id || latestMove?.version !== receipt.roleVersion) {
        const moverName = latestMove
          ? (ctx.getMember(latestMove.actorId)?.name ?? latestMove.actorName ?? "Someone")
          : "Someone";
        refuseDeleteUndo(
          `${moverName} moved ${TASK_STATUS_ROLE_LABELS[role]} after you did. Nothing changed.`,
        );
      }
    }
  }

  const now = ctx.now;
  const actor = ctx.actorAccountId;
  if (target !== undefined) {
    for (const role of roles) {
      ctx.tx.run("UPDATE task_status_roles SET status_id = ? WHERE role = ?", source.id, role);
    }
  }
  const restored: TaskStatusRow = {
    ...source,
    roles,
    mergedIntoId: null,
    deletedAt: null,
    updatedBy: actor,
    updatedAt: now,
  };
  const nextTarget: TaskStatusRow | undefined =
    target === undefined
      ? undefined
      : {
          ...target,
          roles: sortTaskStatusRoles(target.roles.filter((role) => !roles.includes(role))),
          updatedBy: actor,
          updatedAt: now,
        };
  updateTaskStatusRow(ctx, restored);
  if (nextTarget) updateTaskStatusRow(ctx, nextTarget);
  writeTaskStatusVersion(ctx, restored.id, nextTaskStatusVersion(ctx));
  if (nextTarget) writeTaskStatusVersion(ctx, nextTarget.id, nextTaskStatusVersion(ctx));
  writeTaskStatusCategoryVersion(ctx, source.category, nextTaskStatusCategoryVersion(ctx));
  if (roles.length > 0) {
    const roleVersion = nextTaskStatusRoleVersion(ctx);
    for (const role of roles) {
      writeTaskStatusRoleMove(ctx, {
        role,
        version: roleVersion,
        actorId: actor,
        actorName: ctx.actorName,
      });
    }
  }
  deleteTaskStatusDeletion(ctx, source.id);
  markTaskStatusDeleteUndone(ctx, operationId);
  emitTaskStatusChange(ctx, restored);
  if (nextTarget) emitTaskStatusChange(ctx, nextTarget);
  return { status: restored, ...(nextTarget && { target: nextTarget }) };
}
