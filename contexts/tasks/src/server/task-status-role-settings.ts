import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";

import {
  TASK_STATUS_ROLE_LABELS,
  TASK_STATUS_ROLE_WHY,
  isCanonicalTaskStatus,
  isTaskStatusRoleAllowedInCategory,
  moveTaskStatusRoleInputSchema,
  sortTaskStatusRoles,
  undoTaskStatusRoleMoveInputSchema,
  type MoveTaskStatusRoleResult,
  type TaskStatusRole,
  type TaskStatusRow,
  type UndoTaskStatusRoleMoveResult,
} from "../contract.ts";
import { readTaskStatuses, readTaskStatusRoleStatusId } from "./task-status-records.ts";
import {
  emitTaskStatusChange,
  markTaskStatusRoleMoveUndone,
  nextTaskStatusRoleVersion,
  parseTaskStatusInput,
  readTaskStatusRoleMove,
  readTaskStatusRoleMoveUndoReceipt,
  updateTaskStatusRow,
  writeTaskStatusRoleMove,
  writeTaskStatusRoleMoveUndoReceipt,
} from "./task-status-settings-records.ts";

// Moving a Task status role and undoing it (ADR-0088, Design Decision 0154). Role moves
// bump role versions and actors separately from status field versions so field Undo receipts
// stay independent and a refused role Undo can name who moved it.

function writeStatusRoleChange(
  ctx: WorkspaceMutationContext,
  status: TaskStatusRow,
  roles: readonly TaskStatusRole[],
): TaskStatusRow {
  const next: TaskStatusRow = {
    ...status,
    roles: sortTaskStatusRoles(roles),
    updatedBy: ctx.actorAccountId,
    updatedAt: ctx.now,
  };
  updateTaskStatusRow(ctx, next);
  return next;
}

function refuseRoleUndo(reason: string): never {
  throw new WorkspaceStoreError("CONFLICT", reason);
}

export function handleMoveTaskStatusRole(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): MoveTaskStatusRoleResult {
  const input = parseTaskStatusInput(moveTaskStatusRoleInputSchema, raw);
  const statuses = readTaskStatuses(ctx.tx);
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const currentHolderId = readTaskStatusRoleStatusId(ctx.tx, input.role);
  if (currentHolderId === null) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "No Task status holds this role.");
  }
  const current = statusById.get(currentHolderId);
  if (!current || !isCanonicalTaskStatus(current)) {
    throw new WorkspaceStoreError("CONFLICT", "The status holding this role is unavailable.");
  }
  const target = statusById.get(input.statusId);
  if (!target || !isCanonicalTaskStatus(target)) {
    throw new WorkspaceStoreError("NOT_FOUND", "This status no longer exists.");
  }
  if (current.id === target.id) {
    return { role: input.role, statusId: target.id, statuses: [target] };
  }
  if (!isTaskStatusRoleAllowedInCategory(input.role, target.category)) {
    throw new WorkspaceStoreError("INVALID_MUTATION", TASK_STATUS_ROLE_WHY[input.role]);
  }

  ctx.tx.run("UPDATE task_status_roles SET status_id = ? WHERE role = ?", target.id, input.role);
  const from = writeStatusRoleChange(
    ctx,
    current,
    current.roles.filter((role) => role !== input.role),
  );
  const to = writeStatusRoleChange(ctx, target, [...target.roles, input.role]);
  const version = nextTaskStatusRoleVersion(ctx);
  writeTaskStatusRoleMove(ctx, {
    role: input.role,
    version,
    actorId: ctx.actorAccountId,
    actorName: ctx.actorName,
  });
  writeTaskStatusRoleMoveUndoReceipt(ctx, {
    role: input.role,
    fromStatusId: current.id,
    toStatusId: target.id,
    version,
  });
  emitTaskStatusChange(ctx, from);
  emitTaskStatusChange(ctx, to);
  return { role: input.role, statusId: target.id, statuses: [from, to] };
}

export function handleUndoTaskStatusRoleMove(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): UndoTaskStatusRoleMoveResult {
  const { operationId } = parseTaskStatusInput(undoTaskStatusRoleMoveInputSchema, raw);
  const stored = readTaskStatusRoleMoveUndoReceipt(ctx, operationId);
  if (!stored) {
    throw new WorkspaceStoreError(
      "CONFLICT",
      "This status role change is no longer available to undo.",
    );
  }
  if (stored.undone !== 0) {
    throw new WorkspaceStoreError("CONFLICT", "This status role change was already undone.");
  }
  const { receipt } = stored;
  const roleLabel = TASK_STATUS_ROLE_LABELS[receipt.role];
  const currentHolderId = readTaskStatusRoleStatusId(ctx.tx, receipt.role);
  const latestMove = readTaskStatusRoleMove(ctx, receipt.role);
  if (currentHolderId !== receipt.toStatusId || latestMove?.version !== receipt.version) {
    const moverName = latestMove
      ? (ctx.getMember(latestMove.actorId)?.name ?? latestMove.actorName ?? "Someone")
      : "Someone";
    refuseRoleUndo(`${moverName} moved ${roleLabel} after you did. Nothing changed.`);
  }

  const statusById = new Map(readTaskStatuses(ctx.tx).map((status) => [status.id, status]));
  const from = statusById.get(receipt.fromStatusId);
  if (!from) {
    refuseRoleUndo(`The previous status for ${roleLabel} is unavailable. Nothing changed.`);
  }
  if (!isCanonicalTaskStatus(from)) {
    refuseRoleUndo(`The status ${from.name} for ${roleLabel} was deleted. Nothing changed.`);
  }
  if (!isTaskStatusRoleAllowedInCategory(receipt.role, from.category)) {
    refuseRoleUndo(`The status ${from.name} for ${roleLabel} cannot hold it now. Nothing changed.`);
  }
  const to = statusById.get(receipt.toStatusId);
  if (!to || !isCanonicalTaskStatus(to)) {
    refuseRoleUndo(`The status holding ${roleLabel} is unavailable. Nothing changed.`);
  }

  ctx.tx.run("UPDATE task_status_roles SET status_id = ? WHERE role = ?", from.id, receipt.role);
  const restoredFrom = writeStatusRoleChange(ctx, from, [...from.roles, receipt.role]);
  const restoredTo = writeStatusRoleChange(
    ctx,
    to,
    to.roles.filter((role) => role !== receipt.role),
  );
  writeTaskStatusRoleMove(ctx, {
    role: receipt.role,
    version: nextTaskStatusRoleVersion(ctx),
    actorId: ctx.actorAccountId,
    actorName: ctx.actorName,
  });
  markTaskStatusRoleMoveUndone(ctx, operationId);
  emitTaskStatusChange(ctx, restoredFrom);
  emitTaskStatusChange(ctx, restoredTo);
  return { role: receipt.role, statusId: from.id, statuses: [restoredFrom, restoredTo] };
}
