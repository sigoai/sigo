import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  WorkspaceStoreError,
  type WorkspaceMutationContext,
  type WorkspaceSystemTxContext,
} from "@sigo/workspaces/server";
import { z } from "zod";

import type { CommentSubject } from "../contract.ts";
import {
  COMMENTS_COLLECTION,
  COMMENT_THREADS_COLLECTION,
  groupCommentThreads,
  isComment,
  postCommentInputSchema,
  commentThreadSchema,
  type PostCommentResult,
  type CommentRow,
  type CommentThread,
  type CommentThreadView,
} from "../contract/comments.ts";
import { COMMENT_UPDATES_COLLECTION } from "../contract/updates.ts";
import { recordCommentMentions } from "./comment-mentions.ts";
import { emitPurgedReactions } from "./comment-reactions.ts";
import { followSubject, purgeSubjectNews } from "./followers.ts";
import type { CommentContext } from "./subject.ts";
import { watchUpdates, recordCommentNews } from "./updates.ts";
// Comment threads and comments of subjects in `WorkspaceStore` (ADR-0112).

const THREAD_COLUMNS =
  "id, subject_kind, subject_id, resolved_by, resolved_by_name, resolved_at, conclusion_id AS conclusionId";
// The text of a deleted comment stays here until it is forgotten, but no client receives it.
const COMMENT_COLUMNS = `id, subject_kind, subject_id, thread_id AS threadId, CASE WHEN deleted_at IS NULL THEN body END AS body,
  author_id AS authorId, author_name AS authorName, via, created_at AS createdAt,
  edited_at AS editedAt, deleted_at AS deletedAt`;

// Threads come first, so that a snapshot reads the comments by subject without sorting them.
const COMMENTS_WITH_SUBJECT = `(SELECT id AS opening_id, subject_kind, subject_id FROM comment_threads)
  CROSS JOIN comments ON thread_id = opening_id`;

/** A thread is there for people while one of its comments is. */
const THREAD_IS_SHOWN = `EXISTS (
  SELECT 1 FROM comments live
  WHERE live.thread_id = comment_threads.id AND live.deleted_at IS NULL
)`;
/** A deleted comment keeps its place only as the first one of a thread that is there. */
const COMMENT_IS_SHOWN = `(deleted_at IS NULL OR (id = thread_id AND EXISTS (
  SELECT 1 FROM comments live
  WHERE live.thread_id = comments.thread_id AND live.deleted_at IS NULL
)))`;

const storedThreadSchema = z
  .object({
    id: z.string(),
    subject_kind: z.string(),
    subject_id: z.string(),
    resolved_by: z.string().nullable(),
    resolved_by_name: z.string().nullable(),
    resolved_at: z.number().nullable(),
    conclusionId: z.string().nullable(),
  })
  .transform((row) =>
    commentThreadSchema.parse({
      id: row.id,
      subject: { kind: row.subject_kind, id: row.subject_id },
      resolution:
        row.resolved_at === null
          ? null
          : {
              resolvedBy: row.resolved_by,
              resolvedByName: row.resolved_by_name,
              resolvedAt: row.resolved_at,
              conclusionId: row.conclusionId,
            },
    }),
  );

function parseComment(raw: Record<string, unknown>): CommentRow {
  const { subject_kind, subject_id, ...rest } = raw;
  const row = { ...rest, subject: { kind: subject_kind, id: subject_id } };
  if (!isComment(row)) throw new Error("A stored comment is invalid.");
  return row;
}

// A snapshot has the comments of one subject beside each other, so that a device can read them back from
// few records.
export function readCommentThreads(tx: SqliteExecutor): CommentThread[] {
  return tx
    .all(
      `SELECT ${THREAD_COLUMNS} FROM comment_threads
       WHERE ${THREAD_IS_SHOWN} ORDER BY subject_kind,subject_id`,
    )
    .map((raw) => storedThreadSchema.parse(raw));
}

export function readComments(tx: SqliteExecutor): CommentRow[] {
  return tx
    .all(
      `SELECT ${COMMENT_COLUMNS}
       FROM ${COMMENTS_WITH_SUBJECT}
       WHERE ${COMMENT_IS_SHOWN}
       ORDER BY subject_kind,subject_id`,
    )
    .map(parseComment);
}

/** The threads of one subject with their comments, oldest first. */
export function readDiscussion(
  tx: SqliteExecutor,
  subject: CommentSubject,
  threadId?: string,
): CommentThreadView[] {
  const threads = tx
    .all(
      `SELECT ${THREAD_COLUMNS} FROM comment_threads WHERE subject_kind = ? AND subject_id = ? AND ${THREAD_IS_SHOWN} ${threadId ? "AND id=?" : ""}`,
      subject.kind,
      subject.id,
      ...(threadId ? [threadId] : []),
    )
    .map((raw) => storedThreadSchema.parse(raw));
  const comments = tx
    .all(
      `SELECT ${COMMENT_COLUMNS} FROM ${COMMENTS_WITH_SUBJECT}
       WHERE subject_kind = ? AND subject_id = ? AND ${COMMENT_IS_SHOWN} ${threadId ? "AND thread_id=?" : ""}`,
      subject.kind,
      subject.id,
      ...(threadId ? [threadId] : []),
    )
    .map(parseComment);
  return groupCommentThreads(threads, comments);
}

export function handlePostComment(ctx: CommentContext, rawPayload: unknown): PostCommentResult {
  const parsed = postCommentInputSchema.safeParse(rawPayload);
  if (!parsed.success)
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "Provide a body and a valid anchor only when starting a Document thread.",
    );
  const input = parsed.data;
  const starts = "subject" in input;
  const thread: CommentThread = starts
    ? { id: input.id, subject: input.subject, resolution: null }
    : requireThread(ctx.tx, input.threadId);
  ctx.subjects.requireLive(ctx, thread.subject);
  const announceUpdates = watchUpdates(ctx, thread.subject);
  if (ctx.tx.get("SELECT 1 FROM comments WHERE id = ?", input.id)) {
    throw new WorkspaceStoreError("CONFLICT", "Comment already exists.");
  }

  if (starts) {
    ctx.tx.run(
      "INSERT INTO comment_threads (id, subject_kind,subject_id) VALUES (?, ?, ?)",
      thread.id,
      thread.subject.kind,
      thread.subject.id,
    );
    ctx.subjects.started(
      ctx,
      thread.subject,
      thread.id,
      "anchor" in input ? input.anchor : undefined,
    );
    emitThread(ctx, thread);
  } else {
    const wasGone = !hasLiveComment(ctx.tx, thread.id);
    // Whoever replies has something left to say, so nobody misses it in a fold.
    if (thread.resolution !== null) writeThreadResolution(ctx, thread, null);
    else if (wasGone) emitThread(ctx, thread);
    // Nobody loses a reply to someone else's delete: the thread comes back around it.
    if (wasGone) emitFirstComment(ctx, thread.id);
  }

  const comment = {
    id: input.id,
    subject: thread.subject,
    threadId: thread.id,
    body: input.body,
    authorId: ctx.actorAccountId,
    authorName: ctx.actorName,
    via: ctx.via,
    createdAt: ctx.now,
    editedAt: null,
    deletedAt: null,
  };
  ctx.tx.run(
    `INSERT INTO comments (id, thread_id, body, author_id, author_name, via, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    comment.id,
    comment.threadId,
    comment.body,
    comment.authorId,
    comment.authorName,
    comment.via,
    comment.createdAt,
  );
  syncCommentReferences(ctx, comment.id, comment.body);
  emitComment(ctx, comment);
  followSubject(ctx, thread.subject, ctx.actorAccountId);
  recordCommentNews(ctx, comment, recordCommentMentions(ctx, comment).memberIds);
  announceUpdates();
  return { comment };
}

/** Keeps the uploads that a comment refers to, for as long as people can read it (ADR-0112). */
export function syncCommentReferences(
  ctx: Pick<WorkspaceMutationContext, "syncTextReferences">,
  id: string,
  body: string | null,
): void {
  ctx.syncTextReferences({ entityType: "comment", entityId: id, markdown: body ?? "" });
}

export function emitThread(ctx: WorkspaceMutationContext, thread: CommentThread): void {
  ctx.emitChange({
    collection: COMMENT_THREADS_COLLECTION,
    op: "upsert",
    entityId: thread.id,
    payload: thread,
  });
}

export function emitComment(ctx: WorkspaceMutationContext, comment: CommentRow): void {
  ctx.emitChange({
    collection: COMMENTS_COLLECTION,
    op: "upsert",
    entityId: comment.id,
    payload: comment,
  });
}

/** Brings the place of a deleted first comment back with its thread, which had left every replica. */
export function emitFirstComment(ctx: WorkspaceMutationContext, threadId: string): void {
  const first = readComment(ctx.tx, threadId);
  if (first) emitComment(ctx, first);
}

export function hasLiveComment(tx: SqliteExecutor, threadId: string): boolean {
  const sql = "SELECT 1 FROM comments WHERE thread_id = ? AND deleted_at IS NULL LIMIT 1";
  return tx.get(sql, threadId) !== undefined;
}

/** One comment as clients may see it, whether its thread is there or not. */
export function readComment(tx: SqliteExecutor, id: string): CommentRow | undefined {
  const raw = tx.get(
    `SELECT ${COMMENT_COLUMNS} FROM comments
     JOIN (SELECT id AS opening_id, subject_kind, subject_id FROM comment_threads) ON opening_id = thread_id
     WHERE id = ?`,
    id,
  );
  return raw && parseComment(raw);
}

/** Settles or opens a thread, and tells every replica. */
export function writeThreadResolution(
  ctx: WorkspaceMutationContext,
  before: CommentThread,
  resolution: CommentThread["resolution"],
): CommentThread {
  const thread = { ...before, resolution };
  ctx.tx.run(
    `UPDATE comment_threads
     SET resolved_by = ?, resolved_by_name = ?, resolved_at = ?, conclusion_id = ? WHERE id = ?`,
    resolution?.resolvedBy ?? null,
    resolution?.resolvedByName ?? null,
    resolution?.resolvedAt ?? null,
    resolution?.conclusionId ?? null,
    thread.id,
  );
  emitThread(ctx, thread);
  return thread;
}

export function requireThread(tx: SqliteExecutor, id: string): CommentThread {
  const raw = tx.get(`SELECT ${THREAD_COLUMNS} FROM comment_threads WHERE id = ?`, id);
  if (!raw) throw new WorkspaceStoreError("NOT_FOUND", "This comment thread no longer exists.");
  return storedThreadSchema.parse(raw);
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

export function redactCommentHistory(
  ctx: Pick<WorkspaceMutationContext, "redactEntityHistory" | "now">,
  id: string,
): void {
  ctx.redactEntityHistory({
    collection: COMMENTS_COLLECTION,
    entityId: id,
    redactResult: (result) => withoutText(result, id, ctx.now),
    quotedIn: COMMENT_UPDATES_COLLECTION,
  });
}

/** Tells every replica to drop the discussion of a subject that is about to be purged. */
export function purgeDiscussion(ctx: WorkspaceSystemTxContext, subject: CommentSubject): void {
  purgeSubjectNews(ctx, subject);
  emitPurgedReactions(ctx, subject);
  const idSchema = z.object({ id: z.string() });
  const drop = (collection: string, rows: readonly Record<string, unknown>[]) => {
    for (const row of rows) {
      const { id } = idSchema.parse(row);
      if (collection === COMMENTS_COLLECTION) {
        redactCommentHistory(ctx, id);
        syncCommentReferences(ctx, id, null);
      }
      ctx.emitChange({ collection, op: "delete", entityId: id, payload: null });
    }
  };
  drop(
    COMMENTS_COLLECTION,
    ctx.tx.all(
      `SELECT c.id FROM comments c JOIN comment_threads t ON t.id = c.thread_id
       WHERE t.subject_kind = ? AND t.subject_id = ?`,
      subject.kind,
      subject.id,
    ),
  );
  drop(
    COMMENT_THREADS_COLLECTION,
    ctx.tx.all(
      "SELECT id FROM comment_threads WHERE subject_kind = ? AND subject_id = ?",
      subject.kind,
      subject.id,
    ),
  );
  ctx.tx.run(
    "DELETE FROM comment_threads WHERE subject_kind = ? AND subject_id = ?",
    subject.kind,
    subject.id,
  );
}
