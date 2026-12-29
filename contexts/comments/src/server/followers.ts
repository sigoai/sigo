import type { SqliteExecutor } from "@sigo/sqlite-store";
import type { WorkspaceMutationContext, WorkspaceSystemTxContext } from "@sigo/workspaces/server";
import { z } from "zod";

import type { CommentSubject } from "../contract/comments.ts";
import {
  COMMENT_FOLLOWERS_COLLECTION,
  followerId,
  subjectKey,
  subjectFromKey,
  type Follower,
} from "../contract/followers.ts";

// Who follows a subject in `WorkspaceStore` (ADR-0112).
const accountSchema = z.object({ account_id: z.string() });

const followerRow = accountSchema.extend({ subject_key: z.string() });
export function toFollower(subject: CommentSubject, accountId: string): Follower {
  return { id: followerId(subject, accountId), subject, accountId };
}

/** Every follower of every subject, those of one subject beside each other. */
export function readFollowers(tx: SqliteExecutor): Follower[] {
  return tx
    .all(
      `SELECT subject_key,account_id
       FROM comment_followers WHERE following = 1 ORDER BY subject_key, account_id`,
    )
    .map((raw) => {
      const row = followerRow.parse(raw);
      return toFollower(subjectFromKey(row.subject_key), row.account_id);
    });
}

/**
 * Makes somebody who has to do with a subject follow it, in the transaction that made it so. It changes
 * nothing for a person who stopped following it, or who is not in the Workspace.
 */
export function followSubject(
  ctx: WorkspaceMutationContext,
  subject: CommentSubject,
  accountId: string | null,
): void {
  if (accountId === null || !ctx.getMember(accountId)) return;
  const added = ctx.tx.get(
    `INSERT INTO comment_followers (subject_key, account_id, following) VALUES (?, ?, 1)
     ON CONFLICT DO NOTHING RETURNING account_id`,
    subjectKey(subject),
    accountId,
  );
  if (added) emitFollower(ctx, toFollower(subject, accountId));
}

/** A person who leaves the Workspace follows nothing, and starts anew if they come back. */
export function forgetFollower(ctx: WorkspaceSystemTxContext, accountId: string): void {
  const followed = ctx.tx.all(
    "SELECT subject_key FROM comment_followers WHERE account_id = ? AND following = 1",
    accountId,
  );
  ctx.tx.run("DELETE FROM comment_followers WHERE account_id = ?", accountId);
  for (const raw of followed) {
    const { subject_key: key } = z.object({ subject_key: z.string() }).parse(raw);
    dropFollower(ctx, followerId(subjectFromKey(key), accountId));
  }
}

/** Drop the followers of a purged subject on every replica. */
export function purgeSubjectNews(ctx: WorkspaceSystemTxContext, subject: CommentSubject): void {
  const rows = ctx.tx.all(
    "SELECT account_id FROM comment_followers WHERE subject_key = ? AND following = 1",
    subjectKey(subject),
  );
  ctx.tx.run("DELETE FROM comment_followers WHERE subject_key = ?", subjectKey(subject));
  ctx.tx.run("DELETE FROM comment_update_items WHERE subject_key = ?", subjectKey(subject));
  for (const raw of rows)
    dropFollower(ctx, followerId(subject, accountSchema.parse(raw).account_id));
}

type Emitting = Pick<WorkspaceMutationContext, "emitChange">;

export function emitFollower(ctx: Emitting, follower: Follower): void {
  ctx.emitChange({
    collection: COMMENT_FOLLOWERS_COLLECTION,
    op: "upsert",
    entityId: follower.id,
    payload: follower,
  });
}

export function dropFollower(ctx: Emitting, id: string): void {
  ctx.emitChange({
    collection: COMMENT_FOLLOWERS_COLLECTION,
    op: "delete",
    entityId: id,
    payload: null,
  });
}
