import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import { formatTaskIdentifier, type TaskEvent } from "../contract.ts";
const mentionedInRowSchema = z.object({
  comment_id: z.string(),
  thread_id: z.string(),
  first_at: z.number(),
  author_id: z.string(),
  author_name: z.string().nullable(),
  via: z.string().nullable(),
  subject_id: z.string(),
  subject_kind: z.enum(["task", "document"]),
  number: z.number().nullable(),
  title: z.string().nullable(),
});

/** Where a Task is mentioned now, oldest first, as events of its Activity. */
export function readTaskMentionEvents(
  tx: SqliteExecutor,
  taskId: string,
  workspaceKey: string,
  documents?: import("@sigo/comments/server").DocumentComments,
): TaskEvent[] {
  const rows = tx.all(
    `SELECT m.comment_id, c.thread_id, m.first_at, c.author_id, c.author_name, c.via,
            t.subject_kind, t.subject_id, source.number, source.title
     FROM comment_mentions m
     JOIN comments c ON c.id = m.comment_id
     JOIN comment_threads t ON t.id = c.thread_id
     LEFT JOIN tasks source ON t.subject_kind = 'task' AND source.id = t.subject_id
     WHERE m.kind = 'task' AND m.target_id = ? AND m.is_current = 1
       AND c.deleted_at IS NULL AND source.deleted_at IS NULL
     ORDER BY m.first_at, m.comment_id`,
    taskId,
  );
  const events: TaskEvent[] = [];
  for (const raw of rows) {
    const row = mentionedInRowSchema.parse(raw);
    const source =
      row.subject_kind === "document"
        ? documents?.describe(tx, row.subject_id)
        : row.number !== null && row.title !== null
          ? {
              taskId: row.subject_id,
              identifier: formatTaskIdentifier(workspaceKey, row.number),
              title: row.title,
            }
          : null;
    if (!source) continue;
    events.push({
      id: `mention:${row.comment_id}`,
      taskId,
      kind: "taskId" in source ? "mentioned" : "mentioned_in_document",
      actorAccountId: row.author_id,
      actorName: row.author_name,
      ...(row.via !== null && { via: row.via }),
      fromValue: null,
      toValue: null,
      payload: {
        mentionedIn: {
          ...("taskId" in source ? source : { documentId: source.id, title: source.title }),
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
