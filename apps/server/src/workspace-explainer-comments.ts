import {
  explainerCommentAnswerAttributionSchema,
  MAX_EXPLAINER_COMMENT_LENGTH,
  selectionAnchorSchema,
  type ExplainerCommentAnswerAttribution,
  type ExplainerCommentCommand,
  type ExplainerCommentThread,
} from "@sigo/explainers/contract";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import type { WorkspaceStoreKernel, WorkspaceSystemTxContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  emitWorkspaceExplainerDiscussionChange,
  readWorkspaceExplainerEntries,
  type WorkspaceExplainerEntry,
} from "./workspace-explainer-sharing.ts";

export const workspaceExplainerCommentV4Migration = `
  ALTER TABLE wsx_explainer_comment_threads ADD COLUMN addressed_in_version INTEGER;
  ALTER TABLE wsx_explainer_comment_messages ADD COLUMN answered_by TEXT;
`;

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
  addressed_in_version: z.number().int().positive().nullable().optional(),
});

const messageRow = z.object({
  id: z.uuid(),
  author_id: z.string(),
  author_name: z.string(),
  created_at: z.number(),
  thread_id: z.uuid(),
  text: z.string(),
  answered_by: explainerCommentAnswerAttributionSchema.nullable().optional(),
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
    const message: ExplainerCommentThread["messages"][number] = {
      id: row.id,
      authorName: row.author_name,
      text: row.text,
      createdAt: row.created_at,
      ...(row.answered_by && { answeredBy: row.answered_by }),
      ...(row.author_id === actorId && { isOwn: true }),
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
          addressedInVersion: row.addressed_in_version ?? null,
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
  internalAnsweredBy?: ExplainerCommentAnswerAttribution,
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

  if (internalAnsweredBy && (command.kind !== "reply" || actor.accountId !== explainerOwnerId)) {
    return "forbidden";
  }

  const text = command.text.trim();
  if (!text || text.length > MAX_EXPLAINER_COMMENT_LENGTH) {
    return "conflict";
  }

  const threadId = command.kind === "create" ? command.id : command.threadId;
  const row = thread(tx, entryId, threadId);
  const anchor = command.kind === "create" ? JSON.stringify(command.anchor) : null;
  const answeredBy = command.kind === "reply" ? (internalAnsweredBy ?? null) : null;
  const prior = tx.get(
    "SELECT author_id, thread_id, text, answered_by FROM wsx_explainer_comment_messages WHERE entry_id = ? AND id = ?",
    entryId,
    command.id,
  );
  if (prior) {
    const message = z
      .object({
        author_id: z.string(),
        thread_id: z.string(),
        text: z.string(),
        answered_by: z.string().nullable().optional(),
      })
      .parse(prior);
    const sameTarget =
      command.kind === "create"
        ? row?.version === command.version && row.anchor === anchor
        : threadId !== command.id;
    return sameTarget &&
      message.author_id === actor.accountId &&
      message.thread_id === threadId &&
      message.text === text &&
      (message.answered_by ?? null) === answeredBy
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
    "INSERT INTO wsx_explainer_comment_messages (entry_id, id, thread_id, author_id, author_name, text, created_at, answered_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    entryId,
    command.id,
    threadId,
    actor.accountId,
    actor.name ?? "Workspace member",
    text,
    now,
    answeredBy,
  );
  return "updated";
}

export function markWorkspaceExplainerCommentsAddressed(
  tx: SqliteExecutor,
  entryId: string,
  threadIds: readonly string[],
  version: number,
): boolean {
  let updated = false;
  for (const threadId of threadIds) {
    const row = thread(tx, entryId, threadId);
    if (!row) continue;
    if (
      row.addressed_in_version !== null &&
      row.addressed_in_version !== undefined &&
      row.addressed_in_version >= version
    ) {
      continue;
    }
    tx.run(
      "UPDATE wsx_explainer_comment_threads SET addressed_in_version = ? WHERE entry_id = ? AND id = ?",
      version,
      entryId,
      threadId,
    );
    updated = true;
  }
  return updated;
}

export interface WorkspaceExplainerCommentAccess {
  workspaceId: string;
  entryId: string;
  accountId: string;
  rosterVersion: number;
  write?: {
    authorId: string;
    command: ExplainerCommentCommand;
    answeredBy?: ExplainerCommentAnswerAttribution;
  };
}

function discussionOwner(store: SqliteExecutor, entry: WorkspaceExplainerEntry): string {
  if (entry.copyState !== "retained") return entry.authorId;
  const owner = store.get("SELECT account_id AS id FROM ws_roster WHERE role = 'owner' LIMIT 1");
  return z.object({ id: z.string() }).parse(owner).id;
}

export async function accessWorkspaceExplainerComments(
  kernel: WorkspaceStoreKernel,
  store: SqliteExecutor,
  { entryId, accountId, write }: WorkspaceExplainerCommentAccess,
): Promise<
  WorkspaceExplainerCommentResult | ReturnType<typeof readWorkspaceExplainerComments> | null
> {
  if (!write) {
    const [entry] = readWorkspaceExplainerEntries(store, entryId);
    return entry &&
      kernel.getMemberRole(accountId) &&
      (entry.copyState === "retained" || kernel.getMemberRole(entry.authorId))
      ? readWorkspaceExplainerComments(store, entryId, accountId, discussionOwner(store, entry))
      : null;
  }
  const { authorId, command, answeredBy } = write;
  let result: WorkspaceExplainerCommentResult = "missing";
  await kernel.writeSystemContent((context) => {
    const [entry] = readWorkspaceExplainerEntries(context.tx, entryId);
    const actor = kernel.getMemberInfo(accountId);
    if (
      !entry ||
      entry.authorId !== authorId ||
      !actor ||
      (entry.copyState !== "retained" && !kernel.getMemberRole(authorId)) ||
      entry.copyState === "pending" ||
      (entry.copyState === "retained" &&
        command.kind === "create" &&
        command.version !== entry.version)
    )
      return;
    if (
      answeredBy &&
      (command.kind !== "reply" || entry.copyState || accountId !== entry.authorId)
    ) {
      result = "forbidden";
      return;
    }
    result = mutateWorkspaceExplainerComments(
      context,
      entryId,
      discussionOwner(context.tx, entry),
      actor,
      command,
      answeredBy,
    );
    if (result === "updated") emitWorkspaceExplainerDiscussionChange(context, entry);
  });
  return result;
}
