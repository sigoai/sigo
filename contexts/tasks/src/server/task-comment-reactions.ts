import type { SqliteExecutor } from "@sigo/sqlite-store";
import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";

import {
  TASK_COMMENT_REACTIONS_COLLECTION,
  setTaskCommentReactionInputSchema,
  taskCommentReactionId,
  taskCommentReactionSchema,
  type TaskCommentReaction,
} from "../contract/task-comment-reactions.ts";
import { readTaskComment, requireLiveTask } from "./task-comment-store.ts";

// Emoji reactions to the comments of Tasks (ADR-0112). Those of a deleted comment stay in the store, but
// not on any replica, until the comment is restored or forgotten.

export const TASK_COMMENT_REACTIONS_SQL = `
  CREATE TABLE task_comment_reactions (
    comment_id TEXT NOT NULL REFERENCES task_comments(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    emoji TEXT NOT NULL,
    account_name TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (comment_id, account_id, emoji)
  );
`;

/** One emoji as people see it: with its skin tone, as a flag or a family. Its text form is not one. */
const ONE_EMOJI = new RegExp("^\\p{RGI_Emoji}$", "v");

const SELECT_REACTIONS = `SELECT thread.task_id AS taskId, reaction.comment_id AS commentId, reaction.emoji,
    reaction.account_id AS accountId, reaction.account_name AS accountName, reaction.created_at AS createdAt
  FROM task_comment_reactions reaction
  JOIN task_comments comment ON comment.id = reaction.comment_id
  JOIN task_comment_threads thread ON thread.id = comment.thread_id`;

function parseReaction(raw: Record<string, unknown>): TaskCommentReaction {
  const row = taskCommentReactionSchema.omit({ id: true }).parse(raw);
  return { id: taskCommentReactionId(row), ...row };
}

/** Those of one Task beside each other, as `readTaskComments` has the comments. */
export function readTaskCommentReactions(tx: SqliteExecutor): TaskCommentReaction[] {
  return tx
    .all(`${SELECT_REACTIONS} WHERE comment.deleted_at IS NULL ORDER BY thread.task_id`)
    .map(parseReaction);
}

function readReactionsOf(tx: SqliteExecutor, commentId: string): TaskCommentReaction[] {
  return tx.all(`${SELECT_REACTIONS} WHERE reaction.comment_id = ?`, commentId).map(parseReaction);
}

function emitReaction(
  ctx: Pick<WorkspaceMutationContext, "emitChange">,
  reaction: TaskCommentReaction,
  isThere: boolean,
): void {
  ctx.emitChange({
    collection: TASK_COMMENT_REACTIONS_COLLECTION,
    op: isThere ? "upsert" : "delete",
    entityId: reaction.id,
    payload: isThere ? reaction : null,
  });
}

export function handleSetTaskCommentReaction(ctx: WorkspaceMutationContext, raw: unknown): null {
  const parsed = setTaskCommentReactionInputSchema.safeParse(raw);
  if (!parsed.success || !ONE_EMOJI.test(parsed.data.emoji)) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "A reaction is one emoji.");
  }
  const { commentId, emoji, reacted } = parsed.data;
  const comment = readTaskComment(ctx.tx, commentId);
  if (!comment) throw new WorkspaceStoreError("NOT_FOUND", "This comment no longer exists.");
  requireLiveTask(ctx, comment.taskId);

  const who = { commentId, emoji, accountId: ctx.actorAccountId };
  const reaction: TaskCommentReaction = {
    id: taskCommentReactionId(who),
    taskId: comment.taskId,
    ...who,
    accountName: ctx.actorName,
    createdAt: ctx.now,
  };
  const changed = reacted
    ? ctx.tx.get(
        `INSERT INTO task_comment_reactions (comment_id, account_id, emoji, account_name, created_at)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING 1`,
        commentId,
        reaction.accountId,
        emoji,
        reaction.accountName,
        reaction.createdAt,
      )
    : ctx.tx.get(
        `DELETE FROM task_comment_reactions
         WHERE comment_id = ? AND account_id = ? AND emoji = ? RETURNING 1`,
        commentId,
        reaction.accountId,
        emoji,
      );
  if (changed && comment.deletedAt === null) emitReaction(ctx, reaction, reacted);
  return null;
}

/** Tells every replica that the reactions of a comment went, or came back, with it. */
export function emitReactionsOf(
  ctx: Pick<WorkspaceMutationContext, "tx" | "emitChange">,
  commentId: string,
  isThere: boolean,
): void {
  for (const reaction of readReactionsOf(ctx.tx, commentId)) emitReaction(ctx, reaction, isThere);
}

/** Tells every replica to drop the reactions of a Task that is about to be purged. */
export function emitPurgedTaskReactions(
  ctx: Pick<WorkspaceMutationContext, "tx" | "emitChange">,
  taskId: string,
): void {
  const rows = ctx.tx.all(
    `${SELECT_REACTIONS} WHERE thread.task_id = ? AND comment.deleted_at IS NULL`,
    taskId,
  );
  for (const row of rows) emitReaction(ctx, parseReaction(row), false);
}

export function forgetReactionsOf(tx: SqliteExecutor, commentId: string): void {
  tx.run("DELETE FROM task_comment_reactions WHERE comment_id = ?", commentId);
}
