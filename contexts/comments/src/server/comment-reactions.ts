import type { SqliteExecutor } from "@sigo/sqlite-store";
import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";

import type { CommentSubject } from "../contract.ts";
import {
  COMMENT_REACTIONS_COLLECTION,
  setCommentReactionInputSchema,
  commentReactionId,
  commentReactionSchema,
  type CommentReaction,
} from "../contract/comment-reactions.ts";
import { readComment } from "./comment-store.ts";
import type { CommentContext } from "./subject.ts";

// Emoji reactions to the comments of subjects (ADR-0112). Those of a deleted comment stay in the store, but
// not on any replica, until the comment is restored or forgotten.

/** One emoji as people see it: with its skin tone, as a flag or a family. Its text form is not one. */
const ONE_EMOJI = new RegExp("^\\p{RGI_Emoji}$", "v");

const SELECT_REACTIONS = `SELECT thread.subject_kind, thread.subject_id, reaction.comment_id AS commentId, reaction.emoji,
    reaction.account_id AS accountId, reaction.account_name AS accountName, reaction.created_at AS createdAt
  FROM comment_reactions reaction
  JOIN comments comment ON comment.id = reaction.comment_id
  JOIN comment_threads thread ON thread.id = comment.thread_id`;

function parseReaction(raw: Record<string, unknown>): CommentReaction {
  const row = commentReactionSchema
    .omit({ id: true })
    .parse({ ...raw, subject: { kind: raw["subject_kind"], id: raw["subject_id"] } });
  return { id: commentReactionId(row), ...row };
}

/** Those of one subject beside each other, as `readComments` has the comments. */
export function readCommentReactions(tx: SqliteExecutor): CommentReaction[] {
  return tx
    .all(
      `${SELECT_REACTIONS} WHERE comment.deleted_at IS NULL ORDER BY thread.subject_kind,thread.subject_id`,
    )
    .map(parseReaction);
}

function readReactionsOf(tx: SqliteExecutor, commentId: string): CommentReaction[] {
  return tx.all(`${SELECT_REACTIONS} WHERE reaction.comment_id = ?`, commentId).map(parseReaction);
}

function emitReaction(
  ctx: Pick<WorkspaceMutationContext, "emitChange">,
  reaction: CommentReaction,
  isThere: boolean,
): void {
  ctx.emitChange({
    collection: COMMENT_REACTIONS_COLLECTION,
    op: isThere ? "upsert" : "delete",
    entityId: reaction.id,
    payload: isThere ? reaction : null,
  });
}

export function handleSetCommentReaction(ctx: CommentContext, raw: unknown): null {
  const parsed = setCommentReactionInputSchema.safeParse(raw);
  if (!parsed.success || !ONE_EMOJI.test(parsed.data.emoji)) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "A reaction is one emoji.");
  }
  const { commentId, emoji, reacted } = parsed.data;
  const comment = readComment(ctx.tx, commentId);
  if (!comment) throw new WorkspaceStoreError("NOT_FOUND", "This comment no longer exists.");
  ctx.subjects.requireLive(ctx, comment.subject);

  const who = { commentId, emoji, accountId: ctx.actorAccountId };
  const reaction: CommentReaction = {
    id: commentReactionId(who),
    subject: comment.subject,
    ...who,
    accountName: ctx.actorName,
    createdAt: ctx.now,
  };
  const changed = reacted
    ? ctx.tx.get(
        `INSERT INTO comment_reactions (comment_id, account_id, emoji, account_name, created_at)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING 1`,
        commentId,
        reaction.accountId,
        emoji,
        reaction.accountName,
        reaction.createdAt,
      )
    : ctx.tx.get(
        `DELETE FROM comment_reactions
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

/** Tells every replica to drop the reactions of a subject that is about to be purged. */
export function emitPurgedReactions(
  ctx: Pick<WorkspaceMutationContext, "tx" | "emitChange">,
  subject: CommentSubject,
): void {
  const rows = ctx.tx.all(
    `${SELECT_REACTIONS} WHERE thread.subject_kind = ? AND thread.subject_id = ? AND comment.deleted_at IS NULL`,
    subject.kind,
    subject.id,
  );
  for (const row of rows) emitReaction(ctx, parseReaction(row), false);
}

export function forgetReactionsOf(tx: SqliteExecutor, commentId: string): void {
  tx.run("DELETE FROM comment_reactions WHERE comment_id = ?", commentId);
}
