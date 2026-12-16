import type { WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import type { TaskBulkField } from "../contract/task-bulk.ts";

const fieldWriteSchema: z.ZodObject<{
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

export function recordTaskFieldWrite(
  ctx: WorkspaceMutationContext,
  taskId: string,
  field: TaskBulkField,
  previousValue: string | null,
): void {
  ctx.tx.run(
    `INSERT INTO task_field_writes
       (task_id, field, operation_id, actor_account_id, actor_name, previous_value)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(task_id, field) DO UPDATE SET operation_id = excluded.operation_id,
       actor_account_id = excluded.actor_account_id, actor_name = excluded.actor_name,
       previous_value = excluded.previous_value`,
    taskId,
    field,
    ctx.mutationId,
    ctx.actorAccountId,
    ctx.actorName,
    previousValue,
  );
}

export function readTaskFieldWrite(
  ctx: WorkspaceMutationContext,
  taskId: string,
  field: TaskBulkField,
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
