import { extractMentionReferences } from "@sigo/collab/schema";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import type { WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import { formatTaskIdentifier, type TaskEvent } from "../contract.ts";
import type { TaskComment } from "../contract/task-comments.ts";
import { followTask } from "./task-followers.ts";
import { emitTask, projectForTask } from "./task-store-records.ts";
import { readStoredTask, toTaskRow } from "./task-store-schema.ts";

// Whom and which Tasks a comment names (ADR-0112, decision 0215). A row stays when an edit takes the name
// out, so that putting it back is no news. A linked Task shows in its Activity where it is mentioned; that
// line is read from here and not stored twice, so it goes and comes back with the comment.

export const TASK_COMMENT_MENTIONS_SQL = `
  CREATE TABLE task_comment_mentions (
    comment_id TEXT NOT NULL REFERENCES task_comments(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('member', 'task')),
    target_id TEXT NOT NULL,
    first_at INTEGER NOT NULL,
    -- 0 once the text does not name it any more.
    is_current INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (comment_id, kind, target_id)
  ) WITHOUT ROWID;
  CREATE INDEX task_comment_mentions_target_idx ON task_comment_mentions (kind, target_id);
`;

type MentionKind = "member" | "task";

const mentionRowSchema = z.object({
  kind: z.enum(["member", "task"]),
  target_id: z.string(),
  is_current: z.number(),
});

const mentionedInRowSchema = z.object({
  comment_id: z.string(),
  thread_id: z.string(),
  first_at: z.number(),
  author_id: z.string(),
  author_name: z.string().nullable(),
  via: z.string().nullable(),
  task_id: z.string(),
  number: z.number(),
  title: z.string(),
});

export interface NewTaskCommentMentions {
  /** Members of the Workspace that this comment names for the first time. */
  readonly memberIds: readonly string[];
}

interface Mention {
  readonly kind: MentionKind;
  readonly id: string;
}

function namedIn(ctx: WorkspaceMutationContext, comment: TaskComment): readonly Mention[] {
  // Reading Markdown costs more than the rest of a post, and most comments name nobody.
  if (!comment.body?.includes("sigo://")) return [];
  const named: Mention[] = [];
  for (const { targetKind: kind, targetId: id } of extractMentionReferences(comment.body)) {
    if (kind === "member" && ctx.getMember(id)) named.push({ kind, id });
    if (kind === "task" && id !== comment.taskId && readStoredTask(ctx.tx, id))
      named.push({ kind, id });
  }
  return named;
}

/** Lets the open page of a Task read its Activity again: that follows the row of the Task. */
function announceTask(ctx: WorkspaceMutationContext, taskId: string): void {
  const task = readStoredTask(ctx.tx, taskId);
  if (!task || task.deleted_at !== null) return;
  emitTask(ctx, toTaskRow(task, ctx.workspaceKey, projectForTask(ctx.tx, task)));
}

const keyOf = (kind: MentionKind, id: string) => `${kind}:${id}`;

/**
 * Writes down whom and what a posted or edited comment names, and tells what it did not name before.
 * People who are named for the first time follow the Task.
 */
export function recordTaskCommentMentions(
  ctx: WorkspaceMutationContext,
  comment: TaskComment,
): NewTaskCommentMentions {
  const before = new Map(
    ctx.tx
      .all(
        "SELECT kind, target_id, is_current FROM task_comment_mentions WHERE comment_id = ?",
        comment.id,
      )
      .map((raw) => mentionRowSchema.parse(raw))
      .map((row) => [keyOf(row.kind, row.target_id), row]),
  );
  const named = namedIn(ctx, comment);
  const memberIds: string[] = [];
  for (const { kind, id } of named) {
    const known = before.get(keyOf(kind, id));
    before.delete(keyOf(kind, id));
    if (known?.is_current) continue;
    ctx.tx.run(
      `INSERT INTO task_comment_mentions (comment_id, kind, target_id, first_at) VALUES (?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET is_current = 1`,
      comment.id,
      kind,
      id,
      ctx.now,
    );
    if (kind === "task") announceTask(ctx, id);
    else if (!known) {
      memberIds.push(id);
      followTask(ctx, comment.taskId, id);
    }
  }
  for (const { kind, target_id: id, is_current: isCurrent } of before.values()) {
    if (!isCurrent) continue;
    ctx.tx.run(
      `UPDATE task_comment_mentions SET is_current = 0
       WHERE comment_id = ? AND kind = ? AND target_id = ?`,
      comment.id,
      kind,
      id,
    );
    if (kind === "task") announceTask(ctx, id);
  }
  return { memberIds };
}

/** A comment was deleted or restored, and with it the line in each Task that it links. */
export function announceMentionedTasks(ctx: WorkspaceMutationContext, commentId: string): void {
  const linked = ctx.tx.all(
    `SELECT kind, target_id, is_current FROM task_comment_mentions
     WHERE comment_id = ? AND kind = 'task' AND is_current = 1`,
    commentId,
  );
  for (const raw of linked) announceTask(ctx, mentionRowSchema.parse(raw).target_id);
}

/** Where a Task is mentioned now, oldest first, as events of its Activity. */
export function readTaskMentionEvents(
  tx: SqliteExecutor,
  taskId: string,
  workspaceKey: string,
): TaskEvent[] {
  const rows = tx.all(
    `SELECT m.comment_id, c.thread_id, m.first_at, c.author_id, c.author_name, c.via,
            source.id AS task_id, source.number, source.title
     FROM task_comment_mentions m
     JOIN task_comments c ON c.id = m.comment_id
     JOIN task_comment_threads t ON t.id = c.thread_id
     JOIN tasks source ON source.id = t.task_id
     WHERE m.kind = 'task' AND m.target_id = ? AND m.is_current = 1
       AND c.deleted_at IS NULL AND source.deleted_at IS NULL
     ORDER BY m.first_at, m.comment_id`,
    taskId,
  );
  const events: TaskEvent[] = [];
  for (const raw of rows) {
    const row = mentionedInRowSchema.parse(raw);
    events.push({
      id: `mention:${row.comment_id}`,
      taskId,
      kind: "mentioned",
      actorAccountId: row.author_id,
      actorName: row.author_name,
      ...(row.via !== null && { via: row.via }),
      fromValue: null,
      toValue: null,
      payload: {
        mentionedIn: {
          taskId: row.task_id,
          identifier: formatTaskIdentifier(workspaceKey, row.number),
          title: row.title,
          threadId: row.thread_id,
          commentId: row.comment_id,
        },
      },
      note: null,
      createdAt: row.first_at,
    });
  }
  return events;
}
