import type { WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

const statusWriteSchema = z.object({
  operationId: z.string(),
  actorAccountId: z.string(),
  previousStatusId: z.string(),
});

export function recordTaskStatusWrite(
  ctx: WorkspaceMutationContext,
  taskId: string,
  previousStatusId: string,
): void {
  ctx.tx.run(
    `INSERT INTO task_status_writes (task_id, operation_id, actor_account_id, previous_status_id)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(task_id) DO UPDATE SET operation_id = excluded.operation_id,
       actor_account_id = excluded.actor_account_id, previous_status_id = excluded.previous_status_id`,
    taskId,
    ctx.mutationId,
    ctx.actorAccountId,
    previousStatusId,
  );
}

export function readOwnedStatusWrite(
  ctx: WorkspaceMutationContext,
  taskId: string,
  operationId: string,
): string | null {
  const read = ctx.tx.get(
    `SELECT operation_id AS operationId, actor_account_id AS actorAccountId,
            previous_status_id AS previousStatusId
     FROM task_status_writes WHERE task_id = ?`,
    taskId,
  );
  if (read === undefined) return null;
  const write = statusWriteSchema.parse(read);
  return write.operationId === operationId && write.actorAccountId === ctx.actorAccountId
    ? write.previousStatusId
    : null;
}
