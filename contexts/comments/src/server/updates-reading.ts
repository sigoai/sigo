import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import type { z } from "zod";

import { subjectKey } from "../contract/followers.ts";
import { markUpdatesReadInputSchema, undoMarkUpdatesReadInputSchema } from "../contract/updates.ts";
import { emitUpdatesOf } from "./updates.ts";

/** As long as `Undo` can bring them back. */
const READ_ITEMS_KEPT_MS = 24 * 60 * 60 * 1000;

/**
 * A person has seen what was new on these subjects, up to `through`. What came after stays unread, and
 * so does a review: seeing a result is not deciding about it (ADR-0125).
 */
export function handleMarkUpdatesRead(ctx: WorkspaceMutationContext, raw: unknown): null {
  const { subjects, through, deviceId, commentIds, heading } = parse(
    markUpdatesReadInputSchema,
    raw,
  );
  ctx.tx.run(
    "DELETE FROM comment_update_items WHERE account_id = ? AND read_at < ?",
    ctx.actorAccountId,
    ctx.now - READ_ITEMS_KEPT_MS,
  );
  const selected = commentIds ? "comment_id IN (SELECT value FROM json_each(?))" : "0";
  const filter = heading
    ? `AND (kind <> 'comment' OR ${selected})`
    : commentIds
      ? `AND ${selected}`
      : "";
  const read = ctx.tx.all(
    `UPDATE comment_update_items SET read_by = ?, read_at = ?
     WHERE account_id = ? AND read_by IS NULL AND seq <= ? AND kind <> 'review'
       AND subject_key IN (SELECT value FROM json_each(?))
     ${filter}
     RETURNING subject_key, is_mention, kind`,
    ctx.mutationId,
    ctx.now,
    ctx.actorAccountId,
    through,
    JSON.stringify(subjects.map(subjectKey)),
    ...(commentIds ? [JSON.stringify(commentIds)] : []),
  );
  emitUpdatesOf(ctx, ctx.actorAccountId, read, deviceId);
  return null;
}

/** Makes unread again what one mutation of the same person read. */
export function handleUndoMarkUpdatesRead(ctx: WorkspaceMutationContext, raw: unknown): null {
  const { operationId } = parse(undoMarkUpdatesReadInputSchema, raw);
  const unread = ctx.tx.all(
    `UPDATE comment_update_items SET read_by = NULL, read_at = NULL
     WHERE account_id = ? AND read_by = ? RETURNING subject_key, is_mention, kind`,
    ctx.actorAccountId,
    operationId,
  );
  emitUpdatesOf(ctx, ctx.actorAccountId, unread);
  return null;
}

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid updates.");
  return parsed.data;
}
