import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  TASK_STATUSES_COLLECTION,
  taskStatusCategorySchema,
  taskStatusColorSchema,
  taskStatusRoleSchema,
  type TaskStatusCategory,
  type TaskStatusRole,
  type TaskStatusRow,
} from "../contract.ts";

// Shared row writes, optimistic-concurrency versions, and Undo receipts for Workspace status
// settings mutations (ADR-0088, Design Decision 0154).

export function parseTaskStatusInput<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  if (!issue) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid status input.");
  if (issue.code === "unrecognized_keys" && issue.keys.includes("category")) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "A status keeps its category.");
  }
  if (issue.path[0] === "role") {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Unknown status role.");
  }
  if (issue.path[0] === "name" || issue.path[0] === "description") {
    throw new WorkspaceStoreError("INVALID_MUTATION", issue.message);
  }
  throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid status input.");
}

export function emitTaskStatusChange(ctx: WorkspaceMutationContext, status: TaskStatusRow): void {
  ctx.emitChange({
    collection: TASK_STATUSES_COLLECTION,
    op: "upsert",
    entityId: status.id,
    payload: status,
  });
}

export function insertTaskStatusRow(ctx: WorkspaceMutationContext, status: TaskStatusRow): void {
  ctx.tx.run(
    `INSERT INTO task_statuses (
       id, name, name_key, description, color, category, position,
       merged_into_id, deleted_at, created_by, updated_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    status.id,
    status.name,
    status.nameKey,
    status.description,
    status.color,
    status.category,
    status.position,
    status.mergedIntoId,
    status.deletedAt,
    status.createdBy,
    status.updatedBy,
    status.createdAt,
    status.updatedAt,
  );
}

export function updateTaskStatusRow(ctx: WorkspaceMutationContext, status: TaskStatusRow): void {
  ctx.tx.run(
    `UPDATE task_statuses
     SET name = ?, name_key = ?, description = ?, color = ?, position = ?,
         merged_into_id = ?, deleted_at = ?, updated_by = ?, updated_at = ?
     WHERE id = ?`,
    status.name,
    status.nameKey,
    status.description,
    status.color,
    status.position,
    status.mergedIntoId,
    status.deletedAt,
    status.updatedBy,
    status.updatedAt,
    status.id,
  );
}

const versionRowSchema = z.object({ version: z.number().int() });

export function readTaskStatusVersion(ctx: WorkspaceMutationContext, statusId: string): number {
  const row = ctx.tx.get("SELECT version FROM task_status_versions WHERE status_id = ?", statusId);
  return row ? versionRowSchema.parse(row).version : 0;
}

export function writeTaskStatusVersion(
  ctx: WorkspaceMutationContext,
  statusId: string,
  version: number,
): void {
  ctx.tx.run(
    `INSERT INTO task_status_versions (status_id, version) VALUES (?, ?)
     ON CONFLICT(status_id) DO UPDATE SET version = excluded.version`,
    statusId,
    version,
  );
}

export function readTaskStatusCategoryVersion(
  ctx: WorkspaceMutationContext,
  category: TaskStatusCategory,
): number {
  const row = ctx.tx.get(
    "SELECT version FROM task_status_category_versions WHERE category = ?",
    category,
  );
  return row ? versionRowSchema.parse(row).version : 0;
}

export function writeTaskStatusCategoryVersion(
  ctx: WorkspaceMutationContext,
  category: TaskStatusCategory,
  version: number,
): void {
  ctx.tx.run(
    `INSERT INTO task_status_category_versions (category, version) VALUES (?, ?)
     ON CONFLICT(category) DO UPDATE SET version = excluded.version`,
    category,
    version,
  );
}

export function nextTaskStatusVersion(ctx: WorkspaceMutationContext): number {
  return ctx.nextCounter("task_status_version");
}

export function nextTaskStatusCategoryVersion(ctx: WorkspaceMutationContext): number {
  return ctx.nextCounter("task_status_category_version");
}

export const priorTaskStatusSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  nameKey: z.ZodString;
  description: z.ZodString;
  color: typeof taskStatusColorSchema;
  category: typeof taskStatusCategorySchema;
  position: z.ZodNumber;
}> = z.object({
  id: z.string(),
  name: z.string(),
  nameKey: z.string(),
  description: z.string(),
  color: taskStatusColorSchema,
  category: taskStatusCategorySchema,
  position: z.number().int(),
});
export type PriorTaskStatus = z.infer<typeof priorTaskStatusSchema>;

export function priorTaskStatus(status: TaskStatusRow): PriorTaskStatus {
  return {
    id: status.id,
    name: status.name,
    nameKey: status.nameKey,
    description: status.description,
    color: status.color,
    category: status.category,
    position: status.position,
  };
}

export type TaskStatusUndoReceipt =
  | {
      readonly kind: "create";
      readonly statusId: string;
      readonly version: number;
    }
  | {
      readonly kind: "update";
      readonly rows: readonly PriorTaskStatus[];
      readonly versions: Readonly<Record<string, number>>;
      readonly category?: TaskStatusCategory | undefined;
      readonly categoryVersion?: number | undefined;
    };

export const taskStatusUndoReceiptSchema: z.ZodType<TaskStatusUndoReceipt> = z.discriminatedUnion(
  "kind",
  [
    z.object({
      kind: z.literal("create"),
      statusId: z.string(),
      version: z.number().int(),
    }),
    z.object({
      kind: z.literal("update"),
      rows: z.array(priorTaskStatusSchema).min(1),
      versions: z.record(z.string(), z.number().int()),
      category: taskStatusCategorySchema.optional(),
      categoryVersion: z.number().int().optional(),
    }),
  ],
);

export function writeTaskStatusUndoReceipt(
  ctx: WorkspaceMutationContext,
  receipt: TaskStatusUndoReceipt,
): void {
  ctx.tx.run(
    `INSERT INTO task_status_undo_operations (actor_id, operation_id, undone, receipt_json)
     VALUES (?, ?, 0, ?)`,
    ctx.actorAccountId,
    ctx.mutationId,
    JSON.stringify(receipt),
  );
}

export interface TaskStatusRoleMoveRecord {
  readonly role: TaskStatusRole;
  readonly version: number;
  readonly actorId: string;
  readonly actorName: string | null;
}

const taskStatusRoleMoveRowSchema = z.object({
  role: taskStatusRoleSchema,
  version: z.number().int(),
  actorId: z.string(),
  actorName: z.string().nullable(),
});

export function readTaskStatusRoleMove(
  ctx: WorkspaceMutationContext,
  role: TaskStatusRole,
): TaskStatusRoleMoveRecord | undefined {
  const row = ctx.tx.get(
    `SELECT role, version, actor_id AS actorId, actor_name AS actorName
     FROM task_status_role_moves WHERE role = ?`,
    role,
  );
  return row ? taskStatusRoleMoveRowSchema.parse(row) : undefined;
}

export function writeTaskStatusRoleMove(
  ctx: WorkspaceMutationContext,
  move: TaskStatusRoleMoveRecord,
): void {
  ctx.tx.run(
    `INSERT INTO task_status_role_moves (role, version, actor_id, actor_name)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(role) DO UPDATE SET
       version = excluded.version,
       actor_id = excluded.actor_id,
       actor_name = excluded.actor_name`,
    move.role,
    move.version,
    move.actorId,
    move.actorName,
  );
}

export function nextTaskStatusRoleVersion(ctx: WorkspaceMutationContext): number {
  return ctx.nextCounter("task_status_role_version");
}

export const taskStatusRoleMoveUndoReceiptSchema: z.ZodObject<{
  role: typeof taskStatusRoleSchema;
  fromStatusId: z.ZodString;
  toStatusId: z.ZodString;
  version: z.ZodNumber;
}> = z.object({
  role: taskStatusRoleSchema,
  fromStatusId: z.string().min(1).max(64),
  toStatusId: z.string().min(1).max(64),
  version: z.number().int(),
});
export type TaskStatusRoleMoveUndoReceipt = z.infer<typeof taskStatusRoleMoveUndoReceiptSchema>;

export function writeTaskStatusRoleMoveUndoReceipt(
  ctx: WorkspaceMutationContext,
  receipt: TaskStatusRoleMoveUndoReceipt,
): void {
  ctx.tx.run(
    `INSERT INTO task_status_role_move_undo_operations (actor_id, operation_id, undone, receipt_json)
     VALUES (?, ?, 0, ?)`,
    ctx.actorAccountId,
    ctx.mutationId,
    JSON.stringify(receipt),
  );
}

export interface StoredTaskStatusRoleMoveUndoReceipt {
  readonly undone: number;
  readonly receipt: TaskStatusRoleMoveUndoReceipt;
}

export function readTaskStatusRoleMoveUndoReceipt(
  ctx: WorkspaceMutationContext,
  operationId: string,
): StoredTaskStatusRoleMoveUndoReceipt | undefined {
  const raw = ctx.tx.get(
    `SELECT receipt_json AS receiptJson, undone
     FROM task_status_role_move_undo_operations WHERE actor_id = ? AND operation_id = ?`,
    ctx.actorAccountId,
    operationId,
  );
  if (!raw) return undefined;
  const { receiptJson, undone } = z
    .object({ receiptJson: z.string(), undone: z.number().int() })
    .parse(raw);
  return {
    undone,
    receipt: taskStatusRoleMoveUndoReceiptSchema.parse(JSON.parse(receiptJson)),
  };
}

export function markTaskStatusRoleMoveUndone(
  ctx: WorkspaceMutationContext,
  operationId: string,
): void {
  ctx.tx.run(
    `UPDATE task_status_role_move_undo_operations SET undone = 1
     WHERE actor_id = ? AND operation_id = ?`,
    ctx.actorAccountId,
    operationId,
  );
}
