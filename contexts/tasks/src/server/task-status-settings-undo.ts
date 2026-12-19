import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  TASK_STATUSES_COLLECTION,
  isCanonicalTaskStatus,
  resolveTaskStatus,
  taskStatusRowSchema,
  undoTaskStatusInputSchema,
  type TaskStatusRow,
  type UndoTaskStatusResult,
} from "../contract.ts";
import { readTaskStatuses } from "./task-status-records.ts";
import {
  emitTaskStatusChange,
  nextTaskStatusCategoryVersion,
  nextTaskStatusVersion,
  parseTaskStatusInput,
  readTaskStatusCategoryVersion,
  readTaskStatusVersion,
  taskStatusUndoReceiptSchema,
  updateTaskStatusRow,
  writeTaskStatusCategoryVersion,
  writeTaskStatusVersion,
  type TaskStatusUndoReceipt,
} from "./task-status-settings-records.ts";

// Undo of status create, field edits, and category reorder. Receipts are keyed by actor and the
// original mutation ID and guarded by per-status and per-category versions, so concurrent edits
// since the action refuse the inverse without changing anything (ADR-0088, Design Decision 0154).

function refuseUndo(reason: string): never {
  throw new WorkspaceStoreError("CONFLICT", `${reason} Nothing was changed.`);
}

function markUndone(ctx: WorkspaceMutationContext, operationId: string): void {
  ctx.tx.run(
    `UPDATE task_status_undo_operations SET undone = 1
     WHERE actor_id = ? AND operation_id = ?`,
    ctx.actorAccountId,
    operationId,
  );
}

export function handleUndoTaskStatus(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): UndoTaskStatusResult {
  const { operationId } = parseTaskStatusInput(undoTaskStatusInputSchema, raw);
  const rawReceipt = ctx.tx.get(
    `SELECT receipt_json AS receiptJson, undone
     FROM task_status_undo_operations WHERE actor_id = ? AND operation_id = ?`,
    ctx.actorAccountId,
    operationId,
  );
  if (!rawReceipt) refuseUndo("This status change is no longer available to undo.");
  const { receiptJson, undone } = z
    .object({ receiptJson: z.string(), undone: z.number().int() })
    .parse(rawReceipt);
  if (undone !== 0) refuseUndo("This status change was already undone.");
  const receipt = taskStatusUndoReceiptSchema.parse(JSON.parse(receiptJson));
  return receipt.kind === "create"
    ? undoCreate(ctx, operationId, receipt)
    : undoUpdate(ctx, operationId, receipt);
}

const taskStatusReferenceSchema = z.object({ statusId: z.string() });

function undoCreate(
  ctx: WorkspaceMutationContext,
  operationId: string,
  receipt: Extract<TaskStatusUndoReceipt, { kind: "create" }>,
): UndoTaskStatusResult {
  const statuses = readTaskStatuses(ctx.tx);
  const status = statuses.find((entry) => entry.id === receipt.statusId);
  if (!status || status.deletedAt !== null) {
    refuseUndo("This status changed after you did.");
  }
  if (readTaskStatusVersion(ctx, receipt.statusId) !== receipt.version) {
    refuseUndo("This status changed after you did.");
  }
  if (
    ctx.tx.get(
      "SELECT 1 AS present FROM task_status_roles WHERE status_id = ? LIMIT 1",
      receipt.statusId,
    )
  ) {
    refuseUndo("This status holds a Sigo role.");
  }
  const statusById = new Map(statuses.map((entry) => [entry.id, entry]));
  if (
    statuses.some(
      (entry) =>
        entry.id !== receipt.statusId &&
        resolveTaskStatus(entry.id, statusById)?.id === receipt.statusId,
    )
  ) {
    refuseUndo("A status merges into this status.");
  }
  const taskStatusIds = ctx.tx
    .all("SELECT status_id AS statusId FROM tasks")
    .map((raw) => taskStatusReferenceSchema.parse(raw));
  if (
    taskStatusIds.some(
      ({ statusId }) =>
        statusId === receipt.statusId ||
        resolveTaskStatus(statusId, statusById)?.id === receipt.statusId,
    )
  ) {
    refuseUndo("A Task uses this status.");
  }
  ctx.tx.run("DELETE FROM task_statuses WHERE id = ?", receipt.statusId);
  ctx.tx.run("DELETE FROM task_status_versions WHERE status_id = ?", receipt.statusId);
  ctx.emitChange({
    collection: TASK_STATUSES_COLLECTION,
    op: "delete",
    entityId: receipt.statusId,
    payload: null,
  });
  markUndone(ctx, operationId);
  return { statuses: [], deletedIds: [receipt.statusId] };
}

function undoUpdate(
  ctx: WorkspaceMutationContext,
  operationId: string,
  receipt: Extract<TaskStatusUndoReceipt, { kind: "update" }>,
): UndoTaskStatusResult {
  const statuses = readTaskStatuses(ctx.tx);
  const live = statuses.filter(isCanonicalTaskStatus);
  const liveById = new Map(live.map((status) => [status.id, status]));
  for (const row of receipt.rows) {
    const current = liveById.get(row.id);
    if (!current || current.category !== row.category) {
      refuseUndo("A status changed after you did.");
    }
    if (readTaskStatusVersion(ctx, row.id) !== receipt.versions[row.id]) {
      refuseUndo("A status changed after you did.");
    }
    if (current.nameKey !== row.nameKey) {
      const duplicate = live.find(
        (status) => status.id !== row.id && status.nameKey === row.nameKey,
      );
      if (duplicate) refuseUndo(`Another status is named ${duplicate.name} now.`);
    }
  }
  if (
    receipt.category !== undefined &&
    receipt.categoryVersion !== undefined &&
    readTaskStatusCategoryVersion(ctx, receipt.category) !== receipt.categoryVersion
  ) {
    refuseUndo("The status order changed after you did.");
  }

  const version = nextTaskStatusVersion(ctx);
  const restored: TaskStatusRow[] = [];
  for (const row of receipt.rows) {
    const current = liveById.get(row.id);
    if (!current) refuseUndo("A status changed after you did.");
    const next = taskStatusRowSchema.parse({
      ...current,
      name: row.name,
      nameKey: row.nameKey,
      description: row.description,
      color: row.color,
      position: row.position,
      updatedBy: ctx.actorAccountId,
      updatedAt: ctx.now,
    });
    updateTaskStatusRow(ctx, next);
    writeTaskStatusVersion(ctx, next.id, version);
    emitTaskStatusChange(ctx, next);
    restored.push(next);
  }
  if (receipt.category !== undefined && receipt.categoryVersion !== undefined) {
    writeTaskStatusCategoryVersion(ctx, receipt.category, nextTaskStatusCategoryVersion(ctx));
  }
  markUndone(ctx, operationId);
  return { statuses: restored, deletedIds: [] };
}
