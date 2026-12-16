import {
  selectionAnchorSchema,
  type ExplainerCommentCommand,
  type ExplainerCommentThread,
} from "@sigo/explainers/contract";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import type { WorkspaceSystemTxContext } from "@sigo/workspaces/server";
import { z } from "zod";

export const workspaceExplainerCommentTables = `
  CREATE TABLE wsx_explainer_comment_threads (
    entry_id TEXT NOT NULL,
    id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    anchor TEXT NOT NULL,
    resolved_at INTEGER,
    PRIMARY KEY (entry_id, id)
  );
  CREATE TABLE wsx_explainer_comment_messages (
    entry_id TEXT NOT NULL,
    id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (entry_id, id)
  );
  CREATE INDEX wsx_explainer_comment_messages_threads
    ON wsx_explainer_comment_messages (entry_id, thread_id);
`;

const threadRow = z.object({
  id: z.uuid(),
  author_id: z.string(),
  version: z.number(),
  anchor: z.string(),
  resolved_at: z.number().nullable(),
});

const messageRow = z.object({
  id: z.uuid(),
  author_name: z.string(),
  created_at: z.number(),
  thread_id: z.uuid(),
  text: z.string(),
});

export type WorkspaceExplainerCommentResult =
  | "updated"
  | "unchanged"
  | "missing"
  | "forbidden"
  | "conflict";

function thread(tx: SqliteExecutor, entryId: string, id: string) {
  const row = tx.get(
    "SELECT * FROM wsx_explainer_comment_threads WHERE entry_id = ? AND id = ?",
    entryId,
    id,
  );
  return row ? threadRow.parse(row) : null;
}

function canResolve(authorId: string, actorId: string, explainerOwnerId: string) {
  return actorId === authorId || actorId === explainerOwnerId;
}

export function readWorkspaceExplainerComments(
  tx: SqliteExecutor,
  entryId: string,
  actorId: string,
  explainerOwnerId: string,
): { items: ExplainerCommentThread[] } {
  const messages = new Map<string, ExplainerCommentThread["messages"]>();
  for (const raw of tx.all(
    "SELECT * FROM wsx_explainer_comment_messages WHERE entry_id = ? ORDER BY rowid",
    entryId,
  )) {
    const row = messageRow.parse(raw);
    const message = {
      id: row.id,
      authorName: row.author_name,
      text: row.text,
      createdAt: row.created_at,
    };
    const items = messages.get(row.thread_id);
    if (items) items.push(message);
    else messages.set(row.thread_id, [message]);
  }
  return {
    items: tx
      .all(
        "SELECT * FROM wsx_explainer_comment_threads WHERE entry_id = ? ORDER BY rowid DESC",
        entryId,
      )
      .map((raw) => {
        const row = threadRow.parse(raw);
        return {
          id: row.id,
          version: row.version,
          anchor: selectionAnchorSchema.parse(JSON.parse(row.anchor) as unknown),
          resolvedAt: row.resolved_at,
          canResolve: canResolve(row.author_id, actorId, explainerOwnerId),
          messages: messages.get(row.id) ?? [],
        };
      }),
  };
}

export function mutateWorkspaceExplainerComments(
  { tx, now }: WorkspaceSystemTxContext,
  entryId: string,
  explainerOwnerId: string,
  actor: { accountId: string; name: string | null },
  command: ExplainerCommentCommand,
): WorkspaceExplainerCommentResult {
  if (command.kind === "resolve") {
    const row = thread(tx, entryId, command.threadId);
    if (!row) return "missing";
    if (!canResolve(row.author_id, actor.accountId, explainerOwnerId)) return "forbidden";
    if (row.resolved_at !== null) return "unchanged";
    tx.run(
      "UPDATE wsx_explainer_comment_threads SET resolved_at = ? WHERE entry_id = ? AND id = ?",
      now,
      entryId,
      command.threadId,
    );
    return "updated";
  }

  const threadId = command.kind === "create" ? command.id : command.threadId;
  const row = thread(tx, entryId, threadId);
  const anchor = command.kind === "create" ? JSON.stringify(command.anchor) : null;
  const prior = tx.get(
    "SELECT author_id, thread_id, text FROM wsx_explainer_comment_messages WHERE entry_id = ? AND id = ?",
    entryId,
    command.id,
  );
  if (prior) {
    const message = z
      .object({ author_id: z.string(), thread_id: z.string(), text: z.string() })
      .parse(prior);
    const sameTarget =
      command.kind === "create"
        ? row?.version === command.version && row.anchor === anchor
        : threadId !== command.id;
    return sameTarget &&
      message.author_id === actor.accountId &&
      message.thread_id === threadId &&
      message.text === command.text
      ? "unchanged"
      : "conflict";
  }
  if (command.kind === "create") {
    tx.run(
      "INSERT INTO wsx_explainer_comment_threads (entry_id, id, author_id, version, anchor) VALUES (?, ?, ?, ?, ?)",
      entryId,
      threadId,
      actor.accountId,
      command.version,
      anchor,
    );
  } else if (!row) {
    return "missing";
  }
  tx.run(
    "INSERT INTO wsx_explainer_comment_messages VALUES (?, ?, ?, ?, ?, ?, ?)",
    entryId,
    command.id,
    threadId,
    actor.accountId,
    actor.name ?? "Workspace member",
    command.text,
    now,
  );
  return "updated";
}
