import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  TASK_STATUSES_COLLECTION,
  taskStatusCategorySchema,
  taskStatusColorSchema,
  type TaskStatusCategory,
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
         updated_by = ?, updated_at = ?
     WHERE id = ?`,
    status.name,
    status.nameKey,
    status.description,
    status.color,
    status.position,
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
