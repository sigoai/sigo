import type { WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import { taskStatusRoleSchema } from "../contract.ts";

// Delete/merge receipts and deletion audit rows for Workspace status settings (ADR-0088,
// Design Decision 0154). The audit row keeps the deleter name for offline replay notices even
// after the member leaves or changes name.

export const taskStatusDeleteUndoReceiptSchema: z.ZodObject<{
  statusId: z.ZodString;
  targetId: z.ZodNullable<z.ZodString>;
  roles: z.ZodArray<typeof taskStatusRoleSchema>;
  roleVersion: z.ZodNullable<z.ZodNumber>;
}> = z.object({
  statusId: z.string().min(1).max(64),
  targetId: z.string().min(1).max(64).nullable(),
  roles: z.array(taskStatusRoleSchema),
  roleVersion: z.number().int().nullable(),
});
export type TaskStatusDeleteUndoReceipt = z.infer<typeof taskStatusDeleteUndoReceiptSchema>;

export function writeTaskStatusDeleteUndoReceipt(
  ctx: WorkspaceMutationContext,
  receipt: TaskStatusDeleteUndoReceipt,
): void {
  ctx.tx.run(
    `INSERT INTO task_status_delete_undo_operations (actor_id, operation_id, undone, receipt_json)
     VALUES (?, ?, 0, ?)`,
    ctx.actorAccountId,
    ctx.mutationId,
    JSON.stringify(receipt),
  );
}

export interface StoredTaskStatusDeleteUndoReceipt {
  readonly undone: number;
  readonly receipt: TaskStatusDeleteUndoReceipt;
}

export function readTaskStatusDeleteUndoReceipt(
  ctx: WorkspaceMutationContext,
  operationId: string,
): StoredTaskStatusDeleteUndoReceipt | undefined {
  const raw = ctx.tx.get(
    `SELECT receipt_json AS receiptJson, undone
     FROM task_status_delete_undo_operations WHERE actor_id = ? AND operation_id = ?`,
    ctx.actorAccountId,
    operationId,
  );
  if (!raw) return undefined;
  const { receiptJson, undone } = z
    .object({ receiptJson: z.string(), undone: z.number().int() })
    .parse(raw);
  return {
    undone,
    receipt: taskStatusDeleteUndoReceiptSchema.parse(JSON.parse(receiptJson)),
  };
}

export function markTaskStatusDeleteUndone(
  ctx: WorkspaceMutationContext,
  operationId: string,
): void {
  ctx.tx.run(
    `UPDATE task_status_delete_undo_operations SET undone = 1
     WHERE actor_id = ? AND operation_id = ?`,
    ctx.actorAccountId,
    operationId,
  );
}

const taskStatusDeletionRowSchema = z.object({
  statusId: z.string(),
  operationId: z.string(),
  actorId: z.string(),
  actorName: z.string().nullable(),
  targetStatusId: z.string().nullable(),
  deletedAt: z.number().int(),
});

export interface TaskStatusDeletionRecord {
  readonly statusId: string;
  readonly operationId: string;
  readonly actorId: string;
  readonly actorName: string | null;
  readonly targetStatusId: string | null;
  readonly deletedAt: number;
}

export function writeTaskStatusDeletion(
  ctx: WorkspaceMutationContext,
  input: {
    readonly statusId: string;
    readonly targetStatusId: string | null;
    readonly actorName: string | null;
  },
): void {
  ctx.tx.run(
    `INSERT INTO task_status_delete_operations
       (status_id, operation_id, actor_account_id, actor_name, target_status_id, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(status_id) DO UPDATE SET
       operation_id = excluded.operation_id,
       actor_account_id = excluded.actor_account_id,
       actor_name = excluded.actor_name,
       target_status_id = excluded.target_status_id,
       deleted_at = excluded.deleted_at`,
    input.statusId,
    ctx.mutationId,
    ctx.actorAccountId,
    input.actorName,
    input.targetStatusId,
    ctx.now,
  );
}

export function readTaskStatusDeletion(
  ctx: WorkspaceMutationContext,
  statusId: string,
): TaskStatusDeletionRecord | undefined {
  const raw = ctx.tx.get(
    `SELECT status_id AS statusId, operation_id AS operationId,
            actor_account_id AS actorId, actor_name AS actorName,
            target_status_id AS targetStatusId, deleted_at AS deletedAt
     FROM task_status_delete_operations WHERE status_id = ?`,
    statusId,
  );
  return raw === undefined ? undefined : taskStatusDeletionRowSchema.parse(raw);
}

export function deleteTaskStatusDeletion(ctx: WorkspaceMutationContext, statusId: string): void {
  ctx.tx.run("DELETE FROM task_status_delete_operations WHERE status_id = ?", statusId);
}
