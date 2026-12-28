import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import type { z } from "zod";

import {
  markTaskUpdatesReadInputSchema,
  undoMarkTaskUpdatesReadInputSchema,
} from "../contract/task-updates.ts";
import { emitUpdatesOf } from "./task-updates.ts";

/** As long as `Undo` can bring them back. */
const READ_ITEMS_KEPT_MS = 24 * 60 * 60 * 1000;

/** A person has seen what was new on these Tasks, up to `through`. What came after stays unread. */
export function handleMarkTaskUpdatesRead(ctx: WorkspaceMutationContext, raw: unknown): null {
  const { taskIds, through } = parse(markTaskUpdatesReadInputSchema, raw);
  ctx.tx.run(
    "DELETE FROM task_update_items WHERE account_id = ? AND read_at < ?",
    ctx.actorAccountId,
    ctx.now - READ_ITEMS_KEPT_MS,
  );
  const read = ctx.tx.all(
    `UPDATE task_update_items SET read_by = ?, read_at = ?
     WHERE account_id = ? AND read_by IS NULL AND seq <= ?
       AND task_id IN (SELECT value FROM json_each(?))
     RETURNING task_id, is_mention`,
    ctx.mutationId,
    ctx.now,
    ctx.actorAccountId,
    through,
    JSON.stringify(taskIds),
  );
  emitUpdatesOf(ctx, ctx.actorAccountId, read);
  return null;
}

/** Makes unread again what one mutation of the same person read. */
export function handleUndoMarkTaskUpdatesRead(ctx: WorkspaceMutationContext, raw: unknown): null {
  const { operationId } = parse(undoMarkTaskUpdatesReadInputSchema, raw);
  const unread = ctx.tx.all(
    `UPDATE task_update_items SET read_by = NULL, read_at = NULL
     WHERE account_id = ? AND read_by = ? RETURNING task_id, is_mention`,
    ctx.actorAccountId,
    operationId,
  );
  emitUpdatesOf(ctx, ctx.actorAccountId, unread);
  return null;
}

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Task updates.");
  return parsed.data;
}
