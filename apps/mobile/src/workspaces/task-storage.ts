import {
  commentIdSchema,
  documentThreadSchema,
  subjectFromKey,
  subjectKey,
  type CommentSubject,
  type DocumentThread,
} from "@sigo/comments/contract";
import { offlineSnapshotTtl } from "@sigo/state";
import { taskContextSchema, type TaskContext } from "@sigo/tasks/task-context";
import { WORKSPACE_SYNC_CONTRACT_VERSION, workspaceIdSchema } from "@sigo/workspaces/contract";
import { z } from "zod";

import { withTaskStorage } from "../storage/offline-snapshot-db.ts";

export type Scope = { origin: string; session: string };
export type Subject = { workspaceId: string; subject: CommentSubject };
export type Thread = Subject & { threadId: string | null };
export type Discussion = TaskContext | DocumentThread;
type Snapshot = Subject & { commentId: string | null };

const draftSchema = z.object({
  text: z.string(),
  mentions: z.array(
    z.object({ start: z.int().nonnegative(), label: z.string(), accountId: z.string() }),
  ),
});
const replySchema = z.object({
  draft: draftSchema,
  reason: z.string().optional(),
  pending: z
    .object({
      id: z.uuid(),
      mutationId: z.uuid(),
      version: z.int().positive(),
      body: z.string(),
      draft: draftSchema,
      paused: z.boolean(),
    })
    .optional(),
});
const replyRowSchema = z.object({
  workspaceId: workspaceIdSchema,
  subject: z.string(),
  threadId: z.union([commentIdSchema, z.literal("")]),
  encoded: z.string(),
});
const snapshotRowSchema = z.object({ encoded: z.string(), saved: z.int().nonnegative() });
export type Draft = z.infer<typeof draftSchema>;
export type Reply = z.infer<typeof replySchema>;
export const emptyReply: Reply = { draft: { text: "", mentions: [] } };

export function restore(reply: Reply, reason: string): Reply {
  if (!reply.pending) return reply;
  const first = reply.pending.draft;
  const prefix = first.text + (reply.draft.text ? "\n" : "");
  return {
    draft: {
      text: prefix + reply.draft.text,
      mentions: [
        ...first.mentions,
        ...reply.draft.mentions.map((mention) => ({
          ...mention,
          start: mention.start + prefix.length,
        })),
      ],
    },
    reason,
  };
}

export function loadReplies(scope: Scope) {
  return withTaskStorage(false, async (db) => {
    const rows = await db.getAllAsync<unknown>(
      "SELECT workspace AS workspaceId, task AS subject, thread AS threadId, encoded FROM task_reply WHERE origin = ? AND session = ?",
      scope.origin,
      scope.session,
    );
    return rows.map((row) => {
      const { encoded, ...thread } = replyRowSchema.parse(row);
      const reply = replySchema.parse(JSON.parse(encoded));
      return {
        thread: {
          ...thread,
          subject: subjectFromKey(thread.subject),
          threadId: thread.threadId || null,
        },
        reply:
          reply.pending && reply.pending.version !== WORKSPACE_SYNC_CONTRACT_VERSION
            ? restore(reply, "Review this reply before sending it again.")
            : reply,
      };
    });
  });
}

export function saveReply(scope: Scope, thread: Thread, reply: Reply) {
  return withTaskStorage(true, async (db) => {
    const key = [
      scope.origin,
      scope.session,
      thread.workspaceId,
      subjectKey(thread.subject),
      thread.threadId ?? "",
    ];
    if (!reply.pending && !reply.draft.text) {
      await db.runAsync(
        "DELETE FROM task_reply WHERE origin = ? AND session = ? AND workspace = ? AND task = ? AND thread = ?",
        key,
      );
    } else {
      await db.runAsync(
        "INSERT OR REPLACE INTO task_reply (origin, session, workspace, task, thread, encoded) VALUES (?, ?, ?, ?, ?, ?)",
        [...key, JSON.stringify(reply)],
      );
    }
  });
}

function snapshotKey({ subject, commentId }: Snapshot) {
  const key = subjectKey(subject);
  return subject.kind === "document" ? key + ":" + commentId : key;
}

export function readTask(scope: Scope, task: Snapshot) {
  return withTaskStorage(false, async (db) => {
    const raw = await db.getFirstAsync<unknown>(
      "SELECT encoded, saved FROM task_snapshot WHERE origin = ? AND session = ? AND workspace = ? AND task = ?",
      scope.origin,
      scope.session,
      task.workspaceId,
      snapshotKey(task),
    );
    if (!raw) return;
    const row = snapshotRowSchema.parse(raw);
    if (Date.now() - row.saved >= offlineSnapshotTtl) return;
    const context =
      task.subject.kind === "document"
        ? documentThreadSchema.parse(JSON.parse(row.encoded))
        : taskContextSchema.parse(JSON.parse(row.encoded));
    if (("document" in context ? context.document.id : context.task.id) === task.subject.id)
      return { context, saved: row.saved };
  });
}

export function eraseWorkspace(scope: Scope, workspaceId: string) {
  return withTaskStorage(false, async (db) => {
    const key = [scope.origin, scope.session, workspaceId];
    await db.runAsync(
      "DELETE FROM task_snapshot WHERE origin = ? AND session = ? AND workspace = ?",
      key,
    );
    await db.runAsync(
      "DELETE FROM task_reply WHERE origin = ? AND session = ? AND workspace = ?",
      key,
    );
  });
}

export function saveTask(scope: Scope, task: Snapshot, context: Discussion | null) {
  return withTaskStorage(!!context, async (db) => {
    const key = [scope.origin, scope.session, task.workspaceId, snapshotKey(task)];
    if (!context) {
      await db.runAsync(
        "DELETE FROM task_snapshot WHERE origin = ? AND session = ? AND workspace = ? AND task = ?",
        key,
      );
      return;
    }
    const now = Date.now();
    await db.runAsync("DELETE FROM task_snapshot WHERE saved <= ?", now - offlineSnapshotTtl);
    await db.runAsync(
      "INSERT OR REPLACE INTO task_snapshot (origin, session, workspace, task, encoded, saved) VALUES (?, ?, ?, ?, ?, ?)",
      [...key, JSON.stringify({ ...context, unread: null }), now],
    );
  });
}
