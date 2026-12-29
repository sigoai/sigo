import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  WorkspaceStoreError,
  type WorkspaceHookContext,
  type WorkspaceMutationContext,
} from "@sigo/workspaces/server";
import { z } from "zod";

import {
  COMMENTS_COLLECTION,
  COMMENT_THREADS_COLLECTION,
  editCommentInputSchema,
  commentIdInputSchema,
  type DeleteCommentResult,
  type DeletedCommentConflictData,
  type PostCommentResult,
  type CommentRow,
} from "../contract/comments.ts";
import { COMMENT_UPDATES_COLLECTION } from "../contract/updates.ts";
import { announceMentionedTasks, recordCommentMentions } from "./comment-mentions.ts";
import { emitReactionsOf, forgetReactionsOf } from "./comment-reactions.ts";
import {
  emitComment,
  emitFirstComment,
  emitThread,
  hasLiveComment,
  readComment,
  requireThread,
  syncCommentReferences,
  writeThreadResolution,
} from "./comment-store.ts";
import type { CommentContext } from "./subject.ts";
import { watchUpdates, recordEditNews } from "./updates.ts";
const COMMENT_RESTORE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

// Editing, deleting and restoring comments (ADR-0112). A deleted text leaves every replica and the
// retained history at once. The store alone keeps it, for the person who deleted it, for 30 days.

const FORGET_ALARM_OWNER = "comments:forget";

const deletionSchema = z.object({ deleted_by: z.string().nullable(), kept: z.number() });
const forgottenSchema = z.object({ id: z.string() });
const dueSchema = z.object({ deleted_at: z.number().nullable() });

export function handleEditComment(ctx: CommentContext, raw: unknown): PostCommentResult {
  const { id, body } = parse(editCommentInputSchema, raw);
  const comment = requireComment(ctx.tx, id);
  if (comment.authorId !== ctx.actorAccountId) {
    throw new WorkspaceStoreError("FORBIDDEN", "Only its author can edit a comment.");
  }
  const { subject } = requireThread(ctx.tx, comment.threadId);
  ctx.subjects.requireLive(ctx, subject);
  if (comment.deletedAt !== null) {
    const data: DeletedCommentConflictData = { reason: "comment_deleted", subject };
    throw new WorkspaceStoreError("CONFLICT", "This comment was deleted.", data);
  }
  if (comment.body === body) return { comment };
  const announceUpdates = watchUpdates(ctx, subject);
  ctx.tx.run("UPDATE comments SET body = ?, edited_at = ? WHERE id = ?", body, ctx.now, id);
  syncCommentReferences(ctx, id, body);
  const edited = { ...comment, body, editedAt: ctx.now };
  emitComment(ctx, edited);
  recordEditNews(ctx, edited, recordCommentMentions(ctx, edited).memberIds);
  announceUpdates();
  return { comment: edited };
}

/** Works in a deleted subject too: what someone wants gone must not come back with the subject. */
export function handleDeleteComment(ctx: CommentContext, raw: unknown): DeleteCommentResult {
  const { id } = parse(commentIdInputSchema, raw);
  const comment = requireComment(ctx.tx, id);
  if (comment.authorId !== ctx.actorAccountId && ctx.actorRole !== "owner") {
    throw new WorkspaceStoreError("FORBIDDEN", "Only its author or an Owner can delete a comment.");
  }
  if (comment.deletedAt !== null) return { id };

  const announceUpdates = watchUpdates(ctx, comment.subject);
  ctx.tx.run(
    "UPDATE comments SET deleted_at = ?, deleted_by = ? WHERE id = ?",
    ctx.now,
    ctx.actorAccountId,
    id,
  );
  syncCommentReferences(ctx, id, null);
  const place: CommentRow = { ...comment, body: null, deletedAt: ctx.now };
  ctx.redactEntityHistory({
    collection: COMMENTS_COLLECTION,
    entityId: id,
    redactResult: (result) => withoutText(result, id, ctx.now),
    quotedIn: COMMENT_UPDATES_COLLECTION,
  });
  announceUpdates();
  scheduleForgetting(ctx);
  announceMentionedTasks(ctx, id);
  emitReactionsOf(ctx, id, false);

  const { threadId } = comment;
  const thread = requireThread(ctx.tx, threadId);
  // The thread stays resolved, only without its conclusion.
  if (thread.resolution?.conclusionId === id)
    writeThreadResolution(ctx, thread, { ...thread.resolution, conclusionId: null });
  const drop = (collection: string, entityId: string) =>
    ctx.emitChange({ collection, op: "delete", entityId, payload: null });
  const opensThread = id === threadId;
  if (hasLiveComment(ctx.tx, threadId)) {
    if (opensThread) emitComment(ctx, place);
    else drop(COMMENTS_COLLECTION, id);
    return { id };
  }
  drop(COMMENTS_COLLECTION, id);
  if (!opensThread) drop(COMMENTS_COLLECTION, threadId);
  drop(COMMENT_THREADS_COLLECTION, threadId);
  return { id };
}

export function handleRestoreComment(ctx: CommentContext, raw: unknown): PostCommentResult {
  const { id } = parse(commentIdInputSchema, raw);
  const place = requireComment(ctx.tx, id);
  const thread = requireThread(ctx.tx, place.threadId);
  ctx.subjects.requireLive(ctx, thread.subject);
  if (place.deletedAt === null) return { comment: place };

  const deletion = deletionSchema.parse(
    ctx.tx.get("SELECT deleted_by, body IS NOT NULL AS kept FROM comments WHERE id = ?", id),
  );
  if (deletion.deleted_by !== ctx.actorAccountId) {
    throw new WorkspaceStoreError(
      "FORBIDDEN",
      "Only the person who deleted a comment can restore it.",
    );
  }
  if (!deletion.kept || place.deletedAt <= ctx.now - COMMENT_RESTORE_WINDOW_MS) {
    throw new WorkspaceStoreError("NOT_FOUND", "This comment can no longer be restored.");
  }
  const threadWasGone = !hasLiveComment(ctx.tx, thread.id);
  const announceUpdates = watchUpdates(ctx, thread.subject);
  ctx.tx.run("UPDATE comments SET deleted_at = NULL, deleted_by = NULL WHERE id = ?", id);
  announceUpdates();
  scheduleForgetting(ctx);
  announceMentionedTasks(ctx, id);

  const comment = requireComment(ctx.tx, id);
  syncCommentReferences(ctx, id, comment.body);
  if (threadWasGone) {
    emitThread(ctx, thread);
    emitFirstComment(ctx, thread.id);
  }
  if (!threadWasGone || id !== thread.id) emitComment(ctx, comment);
  emitReactionsOf(ctx, id, true);
  return { comment };
}

/** Clears the texts that nobody can restore any more. The empty place stays, for late replies. */
export async function forgetDeletedComments(ctx: WorkspaceHookContext): Promise<void> {
  await ctx.runSystemTransaction((system) => {
    const forgotten = system.tx.all(
      `UPDATE comments SET body = NULL, excerpt = NULL
       WHERE deleted_at <= ? AND body IS NOT NULL RETURNING id`,
      system.now - COMMENT_RESTORE_WINDOW_MS,
    );
    for (const row of forgotten) forgetReactionsOf(system.tx, forgottenSchema.parse(row).id);
    if (forgotten.length > 0) scheduleForgetting(system);
  });
}

/** One alarm for all deleted comments, at the time of the oldest. */
function scheduleForgetting(
  ctx: Pick<WorkspaceMutationContext, "tx" | "scheduleAlarm" | "cancelAlarm">,
): void {
  const { deleted_at: oldest } = dueSchema.parse(
    ctx.tx.get(
      `SELECT MIN(deleted_at) AS deleted_at FROM comments
       WHERE deleted_at IS NOT NULL AND body IS NOT NULL`,
    ),
  );
  if (oldest === null) ctx.cancelAlarm(FORGET_ALARM_OWNER);
  else ctx.scheduleAlarm(FORGET_ALARM_OWNER, oldest + COMMENT_RESTORE_WINDOW_MS);
}

/** A recorded result with the comment as it is after its deletion, wherever it stands in it. */
function withoutText(result: unknown, id: string, deletedAt: number): unknown {
  if (Array.isArray(result)) return result.map((item) => withoutText(item, id, deletedAt));
  if (typeof result !== "object" || result === null) return result;
  const copy = Object.fromEntries(
    Object.entries(result).map(([key, value]) => [key, withoutText(value, id, deletedAt)]),
  );
  return copy["id"] === id && typeof copy["body"] === "string"
    ? { ...copy, body: null, deletedAt }
    : copy;
}

function requireComment(tx: SqliteExecutor, id: string): CommentRow {
  const comment = readComment(tx, id);
  if (!comment) throw new WorkspaceStoreError("NOT_FOUND", "This comment no longer exists.");
  return comment;
}

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid comment.");
  return parsed.data;
}
