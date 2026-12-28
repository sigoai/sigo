import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  WorkspaceStoreError,
  type WorkspaceMutationContext,
  type WorkspaceSystemTxContext,
} from "@sigo/workspaces/server";
import { z } from "zod";

import {
  TASK_COMMENTS_COLLECTION,
  TASK_COMMENT_THREADS_COLLECTION,
  groupTaskCommentThreads,
  isTaskComment,
  postTaskCommentInputSchema,
  taskCommentThreadSchema,
  type PostTaskCommentResult,
  type TaskComment,
  type TaskCommentThread,
  type TaskCommentThreadView,
} from "../contract/task-comments.ts";
import { recordTaskCommentMentions } from "./task-comment-mentions.ts";
import { followTask } from "./task-followers.ts";
import { buildDeletedTaskConflictError } from "./task-store-records.ts";
import { readStoredTask } from "./task-store-schema.ts";
import { recordCommentNews, watchTaskUpdates } from "./task-updates.ts";
import type { TaskEventContext } from "./task-write-attribution.ts";

// Comment threads and comments of Tasks in `WorkspaceStore` (ADR-0112).

const THREAD_COLUMNS =
  "id, task_id, resolved_by, resolved_by_name, resolved_at, conclusion_id AS conclusionId";
// The text of a deleted comment stays here until it is forgotten, but no client receives it.
const COMMENT_COLUMNS = `id, task_id AS taskId, thread_id AS threadId, CASE WHEN deleted_at IS NULL THEN body END AS body,
  author_id AS authorId, author_name AS authorName, via, created_at AS createdAt,
  edited_at AS editedAt, deleted_at AS deletedAt`;

// Threads come first, so that a snapshot reads the comments by Task without sorting them.
const COMMENTS_WITH_TASK = `(SELECT id AS opening_id, task_id FROM task_comment_threads)
  CROSS JOIN task_comments ON thread_id = opening_id`;

/** A thread is there for people while one of its comments is. */
const THREAD_IS_SHOWN = `EXISTS (
  SELECT 1 FROM task_comments live
  WHERE live.thread_id = task_comment_threads.id AND live.deleted_at IS NULL
)`;
/** A deleted comment keeps its place only as the first one of a thread that is there. */
const COMMENT_IS_SHOWN = `(deleted_at IS NULL OR (id = thread_id AND EXISTS (
  SELECT 1 FROM task_comments live
  WHERE live.thread_id = task_comments.thread_id AND live.deleted_at IS NULL
)))`;

const storedThreadSchema = z
  .object({
    id: z.string(),
    task_id: z.string(),
    resolved_by: z.string().nullable(),
    resolved_by_name: z.string().nullable(),
    resolved_at: z.number().nullable(),
    conclusionId: z.string().nullable(),
  })
  .transform((row) =>
    taskCommentThreadSchema.parse({
      id: row.id,
      taskId: row.task_id,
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

function parseComment(raw: Record<string, unknown>): TaskComment {
  if (!isTaskComment(raw)) throw new Error("A stored Task comment is invalid.");
  return raw;
}

// A snapshot has the comments of one Task beside each other, so that a device can read them back from
// few records.
export function readTaskCommentThreads(tx: SqliteExecutor): TaskCommentThread[] {
  return tx
    .all(
      `SELECT ${THREAD_COLUMNS} FROM task_comment_threads
       WHERE ${THREAD_IS_SHOWN} ORDER BY task_id`,
    )
    .map((raw) => storedThreadSchema.parse(raw));
}

export function readTaskComments(tx: SqliteExecutor): TaskComment[] {
  return tx
    .all(
      `SELECT ${COMMENT_COLUMNS}
       FROM ${COMMENTS_WITH_TASK}
       WHERE ${COMMENT_IS_SHOWN}
       ORDER BY task_id`,
    )
    .map(parseComment);
}

/** The threads of one Task with their comments, oldest first. */
export function readTaskDiscussion(tx: SqliteExecutor, taskId: string): TaskCommentThreadView[] {
  const threads = tx
    .all(
      `SELECT ${THREAD_COLUMNS} FROM task_comment_threads WHERE task_id = ? AND ${THREAD_IS_SHOWN}`,
      taskId,
    )
    .map((raw) => storedThreadSchema.parse(raw));
  const comments = tx
    .all(
      `SELECT ${COMMENT_COLUMNS} FROM ${COMMENTS_WITH_TASK}
       WHERE task_id = ? AND ${COMMENT_IS_SHOWN}`,
      taskId,
    )
    .map(parseComment);
  return groupTaskCommentThreads(threads, comments);
}

export function handlePostTaskComment(
  ctx: WorkspaceMutationContext & TaskEventContext,
  rawPayload: unknown,
): PostTaskCommentResult {
  const parsed = postTaskCommentInputSchema.safeParse(rawPayload);
  if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Task comment.");
  const input = parsed.data;
  const starts = "taskId" in input;
  const thread: TaskCommentThread = starts
    ? { id: input.id, taskId: input.taskId, resolution: null }
    : requireThread(ctx.tx, input.threadId);
  requireLiveTask(ctx, thread.taskId);
  const announceUpdates = watchTaskUpdates(ctx, thread.taskId);
  if (ctx.tx.get("SELECT 1 FROM task_comments WHERE id = ?", input.id)) {
    throw new WorkspaceStoreError("CONFLICT", "Task comment already exists.");
  }

  if (starts) {
    ctx.tx.run(
      "INSERT INTO task_comment_threads (id, task_id) VALUES (?, ?)",
      thread.id,
      thread.taskId,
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
    taskId: thread.taskId,
    threadId: thread.id,
    body: input.body,
    authorId: ctx.actorAccountId,
    authorName: ctx.actorName,
    via: ctx.taskWriteAttribution?.via ?? null,
    createdAt: ctx.now,
    editedAt: null,
    deletedAt: null,
  };
  ctx.tx.run(
    `INSERT INTO task_comments (id, thread_id, body, author_id, author_name, via, created_at)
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
  followTask(ctx, thread.taskId, ctx.actorAccountId);
  recordCommentNews(ctx, comment, recordTaskCommentMentions(ctx, comment).memberIds);
  announceUpdates();
  return { comment };
}

/** Keeps the uploads that a comment refers to, for as long as people can read it (ADR-0112). */
export function syncCommentReferences(
  ctx: Pick<WorkspaceMutationContext, "syncTextReferences">,
  id: string,
  body: string | null,
): void {
  ctx.syncTextReferences({ entityType: "task_comment", entityId: id, markdown: body ?? "" });
}

export function emitThread(ctx: WorkspaceMutationContext, thread: TaskCommentThread): void {
  ctx.emitChange({
    collection: TASK_COMMENT_THREADS_COLLECTION,
    op: "upsert",
    entityId: thread.id,
    payload: thread,
  });
}

export function emitComment(ctx: WorkspaceMutationContext, comment: TaskComment): void {
  ctx.emitChange({
    collection: TASK_COMMENTS_COLLECTION,
    op: "upsert",
    entityId: comment.id,
    payload: comment,
  });
}

/** Brings the place of a deleted first comment back with its thread, which had left every replica. */
export function emitFirstComment(ctx: WorkspaceMutationContext, threadId: string): void {
  const first = readTaskComment(ctx.tx, threadId);
  if (first) emitComment(ctx, first);
}

export function hasLiveComment(tx: SqliteExecutor, threadId: string): boolean {
  const sql = "SELECT 1 FROM task_comments WHERE thread_id = ? AND deleted_at IS NULL LIMIT 1";
  return tx.get(sql, threadId) !== undefined;
}

/** One comment as clients may see it, whether its thread is there or not. */
export function readTaskComment(tx: SqliteExecutor, id: string): TaskComment | undefined {
  const raw = tx.get(
    `SELECT ${COMMENT_COLUMNS} FROM task_comments
     JOIN (SELECT id AS opening_id, task_id FROM task_comment_threads) ON opening_id = thread_id
     WHERE id = ?`,
    id,
  );
  return raw && parseComment(raw);
}

/** Settles or opens a thread, and tells every replica. */
export function writeThreadResolution(
  ctx: WorkspaceMutationContext,
  before: TaskCommentThread,
  resolution: TaskCommentThread["resolution"],
): TaskCommentThread {
  const thread = { ...before, resolution };
  ctx.tx.run(
    `UPDATE task_comment_threads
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

export function requireThread(tx: SqliteExecutor, id: string): TaskCommentThread {
  const raw = tx.get(`SELECT ${THREAD_COLUMNS} FROM task_comment_threads WHERE id = ?`, id);
  if (!raw) throw new WorkspaceStoreError("NOT_FOUND", "This comment thread no longer exists.");
  return storedThreadSchema.parse(raw);
}

export function requireLiveTask(ctx: WorkspaceMutationContext, taskId: string): void {
  const task = readStoredTask(ctx.tx, taskId);
  if (!task) throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
  if (task.deleted_at !== null) throw buildDeletedTaskConflictError(task, ctx.workspaceKey);
}

/** Tells every replica to drop the discussion of a Task that is about to be purged. */
export function emitPurgedTaskDiscussion(ctx: WorkspaceSystemTxContext, taskId: string): void {
  const idSchema = z.object({ id: z.string() });
  const drop = (collection: string, rows: readonly Record<string, unknown>[]) => {
    for (const row of rows) {
      const { id } = idSchema.parse(row);
      if (collection === TASK_COMMENTS_COLLECTION) syncCommentReferences(ctx, id, null);
      ctx.emitChange({ collection, op: "delete", entityId: id, payload: null });
    }
  };
  drop(
    TASK_COMMENTS_COLLECTION,
    ctx.tx.all(
      `SELECT c.id FROM task_comments c JOIN task_comment_threads t ON t.id = c.thread_id
       WHERE t.task_id = ?`,
      taskId,
    ),
  );
  drop(
    TASK_COMMENT_THREADS_COLLECTION,
    ctx.tx.all("SELECT id FROM task_comment_threads WHERE task_id = ?", taskId),
  );
}
