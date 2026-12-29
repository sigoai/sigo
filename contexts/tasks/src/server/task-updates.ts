import { markdownExcerpt } from "@sigo/collab/schema";
import type { CommentRow } from "@sigo/comments/contract";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import type { WorkspaceMutationContext, WorkspaceSystemTxContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  MAX_TASK_UPDATE_EXCERPT_LENGTH,
  TASK_UPDATES_COLLECTION,
  type TaskNews,
  type TaskUpdate,
} from "../contract/task-updates.ts";
import { markMentionSummary } from "./task-mention-outbox.ts";
import type { TaskEventContext } from "./task-write-attribution.ts";

// What is new for whom (ADR-0112). A row is written to the change log for its person only, and nobody
// else is told that it is theirs (ADR-0113).

const itemSchema = z.object({
  seq: z.number(),
  account_id: z.string(),
  task_id: z.string(),
  kind: z.enum(["comment", "status", "owner"]),
  comment_id: z.string(),
  mentions: z.number(),
  actor_id: z.string(),
  actor_name: z.string().nullable(),
  via: z.string().nullable(),
  excerpt: z.string().nullable(),
  at: z.number(),
});
type Item = z.infer<typeof itemSchema>;

const accountSchema = z.object({ account_id: z.string() });
const touchedSchema = z.object({ task_id: z.string(), is_mention: z.number() });

/** A comment that names somebody still does so, and nobody took it away. */
const IS_MENTION = `(i.is_mention = 1 AND EXISTS (
  SELECT 1 FROM comment_mentions m
  WHERE m.comment_id = i.comment_id AND m.kind = 'member' AND m.target_id = i.account_id
    AND m.is_current = 1
))`;

// In the order of the discussion, so that the first comment of a person is the first one they read.
const unreadItemsSql = (where: string) => `
  SELECT i.seq, i.account_id, i.task_id, i.kind, i.comment_id, ${IS_MENTION} AS mentions,
         coalesce(c.author_id, i.actor_id) AS actor_id,
         CASE WHEN c.id IS NULL THEN i.actor_name ELSE c.author_name END AS actor_name,
         CASE WHEN c.id IS NULL THEN i.via ELSE c.via END AS via, c.excerpt, i.at
  FROM task_update_items i
  JOIN tasks t ON t.id = i.task_id AND t.deleted_at IS NULL
  LEFT JOIN comments c ON c.id = i.comment_id
  LEFT JOIN comments opening ON opening.id = c.thread_id
  WHERE ${where} AND i.read_by IS NULL
    AND (i.comment_id = '' OR (c.id IS NOT NULL AND c.deleted_at IS NULL))
    AND (i.follows = 1 OR ${IS_MENTION})
  ORDER BY i.account_id, i.task_id, opening.created_at, opening.id, c.created_at, c.id`;

function newsOf(item: Item): TaskNews {
  const by = { actorId: item.actor_id, actorName: item.actor_name, via: item.via };
  return item.kind === "comment"
    ? { kind: "comment", ...by, commentId: item.comment_id, excerpt: item.excerpt ?? "" }
    : { kind: item.kind, ...by };
}

/** One row for each person and Task from their unread items. */
function rowsOf(raw: readonly Record<string, unknown>[]) {
  const rows: { readonly accountId: string; readonly update: TaskUpdate }[] = [];
  let latest: Item | undefined;
  let through = 0;
  let mentionedAt: number | null = null;
  let firstCommentId: string | null = null;
  function finish() {
    if (!latest) return;
    const { account_id: accountId, task_id: id, at } = latest;
    const news = newsOf(latest);
    rows.push({
      accountId,
      update: { id, mentionedAt, news, at, firstCommentId, through },
    });
  }
  for (const value of raw) {
    const item = itemSchema.parse(value);
    if (item.account_id !== latest?.account_id || item.task_id !== latest.task_id) {
      finish();
      latest = undefined;
      through = 0;
      mentionedAt = null;
      firstCommentId = null;
    }
    // A mention stands before anything that came after it.
    if (
      !latest ||
      item.mentions > latest.mentions ||
      (item.mentions === latest.mentions && item.seq > latest.seq)
    )
      latest = item;
    through = Math.max(through, item.seq);
    if (item.mentions === 1) mentionedAt = Math.min(mentionedAt ?? item.at, item.at);
    if (item.kind === "comment") firstCommentId ??= item.comment_id;
  }
  finish();
  return rows;
}

/** What is new for `accountId`, and nobody else's. */
export function readTaskUpdates(tx: SqliteExecutor, accountId: string): TaskUpdate[] {
  return rowsOf(tx.all(unreadItemsSql("i.account_id = ?"), accountId)).map(({ update }) => update);
}

function readUpdatesOfTask(tx: SqliteExecutor, taskId: string): ReadonlyMap<string, TaskUpdate> {
  const rows = rowsOf(tx.all(unreadItemsSql("i.task_id = ?"), taskId));
  return new Map(rows.map(({ accountId, update }) => [accountId, update]));
}

type Emitting = Pick<
  WorkspaceMutationContext,
  "tx" | "now" | "emitChange" | "nextCounter" | "scheduleAlarm"
>;

function emitUpdate(
  ctx: Pick<Emitting, "emitChange">,
  accountId: string,
  taskId: string,
  update: TaskUpdate | undefined,
): void {
  ctx.emitChange({
    collection: TASK_UPDATES_COLLECTION,
    op: update ? "upsert" : "delete",
    entityId: taskId,
    payload: update ?? null,
    audienceAccountId: accountId,
    neverShared: true,
  });
}

/**
 * Call it before a write that may change what is new on a Task, and call what it returns after the write:
 * everyone whose row is another one gets it.
 */
export function watchTaskUpdates(ctx: Emitting, taskId: string): () => void {
  const before = readUpdatesOfTask(ctx.tx, taskId);
  return () => emitTaskUpdates(ctx, taskId, before);
}

/** Gives everyone their row of a Task, except those who have the same one already. */
export function emitTaskUpdates(
  ctx: Emitting,
  taskId: string,
  before: ReadonlyMap<string, TaskUpdate> = new Map(),
): void {
  const after = readUpdatesOfTask(ctx.tx, taskId);
  for (const accountId of new Set([...before.keys(), ...after.keys()])) {
    const update = after.get(accountId);
    const known = before.get(accountId);
    if (JSON.stringify(update) === JSON.stringify(known)) continue;
    emitUpdate(ctx, accountId, taskId, update);
    if (isWaiting(known) || isWaiting(update)) markMentionSummary(ctx, accountId);
  }
}

const isWaiting = (update: TaskUpdate | undefined) => typeof update?.mentionedAt === "number";

/** The summary of a mention names its Task, so a new title is for everyone who is waited for there. */
export function announceTaskTitle(ctx: Emitting, taskId: string): void {
  for (const [accountId, update] of readUpdatesOfTask(ctx.tx, taskId))
    if (isWaiting(update)) markMentionSummary(ctx, accountId);
}

interface NewItem {
  readonly accountId: string;
  readonly taskId: string;
  readonly kind: Item["kind"];
  readonly commentId?: string;
  readonly follows: boolean;
  readonly isMention?: boolean;
  readonly knownStatusId?: string;
}

/** An item that is there already comes again as a new one. */
function addItem(ctx: WorkspaceMutationContext & TaskEventContext, item: NewItem): void {
  const { accountId, taskId, kind, commentId = "" } = item;
  const isChange = kind !== "comment";
  dropItem(ctx.tx, item);
  ctx.tx.run(
    `INSERT INTO task_update_items
       (account_id, task_id, kind, comment_id, follows, is_mention, actor_id, actor_name, via,
        known_status_id, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    accountId,
    taskId,
    kind,
    commentId,
    item.follows ? 1 : 0,
    item.isMention ? 1 : 0,
    isChange ? ctx.actorAccountId : null,
    isChange ? ctx.actorName : null,
    isChange ? (ctx.taskWriteAttribution?.via ?? null) : null,
    item.knownStatusId ?? null,
    ctx.now,
  );
}

function dropItem(
  tx: SqliteExecutor,
  { accountId, taskId, kind, commentId = "" }: Omit<NewItem, "follows">,
): void {
  tx.run(
    "DELETE FROM task_update_items WHERE account_id = ? AND task_id = ? AND kind = ? AND comment_id = ?",
    accountId,
    taskId,
    kind,
    commentId,
  );
}

function followersOf(tx: SqliteExecutor, taskId: string): ReadonlySet<string> {
  const rows = tx.all(
    "SELECT account_id FROM task_followers WHERE task_id = ? AND following = 1",
    taskId,
  );
  return new Set(rows.map((raw) => accountSchema.parse(raw).account_id));
}

/** Keeps how a comment starts beside its text. */
function writeExcerpt(tx: SqliteExecutor, { id, body }: CommentRow): void {
  const characters = Array.from(markdownExcerpt(body ?? ""));
  const isLong = characters.length > MAX_TASK_UPDATE_EXCERPT_LENGTH;
  const excerpt = isLong
    ? `${characters.slice(0, MAX_TASK_UPDATE_EXCERPT_LENGTH - 1).join("")}…`
    : characters.join("");
  tx.run("UPDATE comments SET excerpt = ? WHERE id = ?", excerpt, id);
}

/**
 * A new comment is news for everyone who follows the Task and everyone it names. What a person writes is
 * no news to them, except when a coding agent wrote it for them.
 */
export function recordCommentNews(
  ctx: WorkspaceMutationContext,
  comment: CommentRow,
  namedIds: readonly string[],
): void {
  const {
    subject: { id: taskId },
    authorId,
    via,
  } = comment;
  const followers = followersOf(ctx.tx, taskId);
  writeExcerpt(ctx.tx, comment);
  for (const accountId of new Set([...followers, ...namedIds])) {
    if (accountId === authorId && via === null) continue;
    addItem(ctx, {
      accountId,
      taskId,
      kind: "comment",
      commentId: comment.id,
      follows: followers.has(accountId),
      isMention: namedIds.includes(accountId),
    });
  }
  // Whoever answers a thread has dealt with what was said in it.
  if (via === null)
    ctx.tx.run(
      `UPDATE task_update_items SET read_by = ?, read_at = ?
       WHERE account_id = ? AND task_id = ? AND read_by IS NULL
         AND comment_id IN (SELECT id FROM comments WHERE thread_id = ?)`,
      ctx.mutationId,
      ctx.now,
      authorId,
      taskId,
      comment.threadId,
    );
}

/** An edit is news only for the people it names for the first time. */
export function recordEditNews(
  ctx: WorkspaceMutationContext & TaskEventContext,
  comment: CommentRow,
  namedIds: readonly string[],
): void {
  const {
    id,
    subject: { id: taskId },
    authorId,
  } = comment;
  writeExcerpt(ctx.tx, comment);
  const followers = followersOf(ctx.tx, taskId);
  for (const accountId of namedIds) {
    if (accountId === authorId && !ctx.taskWriteAttribution?.via) continue;
    addItem(ctx, {
      accountId,
      taskId,
      kind: "comment",
      commentId: id,
      follows: followers.has(accountId),
      isMention: true,
    });
  }
}

/** A new status is news for everyone who follows the Task, and a new owner hears that it is theirs. */
export function recordTaskChangeNews(
  ctx: WorkspaceMutationContext,
  taskId: string,
  change: {
    readonly status?: { readonly from: string; readonly to: string } | undefined;
    readonly owner?: { readonly from: string | null; readonly to: string | null } | undefined;
  },
): void {
  const { status, owner } = change;
  if (!status && !owner) return;
  const announce = watchTaskUpdates(ctx, taskId);
  const followers = followersOf(ctx.tx, taskId);
  for (const accountId of status ? followers : []) {
    const known = knownStatus(ctx.tx, accountId, taskId) ?? status?.from;
    // Whoever changes the status knows it, and one that is back where it was is no news.
    if (accountId === ctx.actorAccountId || known === status?.to || known === undefined)
      dropItem(ctx.tx, { accountId, taskId, kind: "status" });
    else addItem(ctx, { accountId, taskId, kind: "status", follows: true, knownStatusId: known });
  }
  if (owner?.from) dropItem(ctx.tx, { accountId: owner.from, taskId, kind: "owner" });
  if (owner?.to && owner.to !== ctx.actorAccountId && followers.has(owner.to))
    addItem(ctx, { accountId: owner.to, taskId, kind: "owner", follows: true });
  announce();
}

/** The status that a person saw last, while a change of it is still unread. */
function knownStatus(tx: SqliteExecutor, accountId: string, taskId: string): string | undefined {
  const raw = tx.get(
    `SELECT known_status_id FROM task_update_items
     WHERE account_id = ? AND task_id = ? AND kind = 'status' AND read_by IS NULL`,
    accountId,
    taskId,
  );
  return raw && z.object({ known_status_id: z.string() }).parse(raw).known_status_id;
}

/** Tells a person what is left of the rows of these Tasks, after `rawItems` of theirs were touched. */
export function emitUpdatesOf(
  ctx: Emitting,
  accountId: string,
  rawItems: readonly Record<string, unknown>[],
): void {
  const touched = rawItems.map((raw) => touchedSchema.parse(raw));
  const taskIds = [...new Set(touched.map(({ task_id }) => task_id))];
  const rows = ctx.tx.all(
    unreadItemsSql("i.account_id = ? AND i.task_id IN (SELECT value FROM json_each(?))"),
    accountId,
    JSON.stringify(taskIds),
  );
  const left = new Map(rowsOf(rows).map(({ update }) => [update.id, update]));
  for (const taskId of taskIds) emitUpdate(ctx, accountId, taskId, left.get(taskId));
  if (touched.some(({ is_mention }) => is_mention === 1)) markMentionSummary(ctx, accountId);
}

/** Nothing waits for a person who left, also when they come back. */
export function forgetTaskUpdates(ctx: WorkspaceSystemTxContext, accountId: string): void {
  const forgotten = ctx.tx.all(
    "DELETE FROM task_update_items WHERE account_id = ? RETURNING task_id, is_mention",
    accountId,
  );
  emitUpdatesOf(ctx, accountId, forgotten);
}
