import type { WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import type { TaskBulkField } from "../contract/task-bulk.ts";

export const fieldWriteSchema: z.ZodObject<{
  operationId: z.ZodString;
  actorAccountId: z.ZodString;
  actorName: z.ZodNullable<z.ZodString>;
  previousValue: z.ZodNullable<z.ZodString>;
}> = z.object({
  operationId: z.string(),
  actorAccountId: z.string(),
  actorName: z.string().nullable(),
  previousValue: z.string().nullable(),
});

export type TaskField = TaskBulkField | "projectId";
export type TaskFieldWrite = z.infer<typeof fieldWriteSchema>;

export function recordTaskFieldWrite(
  ctx: WorkspaceMutationContext,
  taskId: string,
  field: TaskField,
  previousValue: string | null,
): void {
  restoreTaskFieldWrite(ctx, taskId, field, {
    operationId: ctx.mutationId,
    actorAccountId: ctx.actorAccountId,
    actorName: ctx.actorName,
    previousValue,
  });
}

export function restoreTaskFieldWrite(
  ctx: WorkspaceMutationContext,
  taskId: string,
  field: TaskField,
  write: TaskFieldWrite | null,
): void {
  if (write === null) {
    ctx.tx.run("DELETE FROM task_field_writes WHERE task_id = ? AND field = ?", taskId, field);
    return;
  }
  ctx.tx.run(
    `INSERT INTO task_field_writes
       (task_id, field, operation_id, actor_account_id, actor_name, previous_value)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(task_id, field) DO UPDATE SET operation_id = excluded.operation_id,
       actor_account_id = excluded.actor_account_id, actor_name = excluded.actor_name,
       previous_value = excluded.previous_value`,
    taskId,
    field,
    write.operationId,
    write.actorAccountId,
    write.actorName,
    write.previousValue,
  );
}

export function readTaskFieldWrite(
  ctx: WorkspaceMutationContext,
  taskId: string,
  field: TaskField,
): z.infer<typeof fieldWriteSchema> | null {
  const read = ctx.tx.get(
    `SELECT operation_id AS operationId, actor_account_id AS actorAccountId,
            actor_name AS actorName, previous_value AS previousValue
     FROM task_field_writes WHERE task_id = ? AND field = ?`,
    taskId,
    field,
  );
  return read === undefined ? null : fieldWriteSchema.parse(read);
}

export function readOwnedStatusWrite(
  ctx: WorkspaceMutationContext,
  taskId: string,
  operationId: string,
): string | null {
  const write = readTaskFieldWrite(ctx, taskId, "statusId");
  return write?.operationId === operationId && write.actorAccountId === ctx.actorAccountId
    ? write.previousValue
    : null;
}
