import { markdownExcerpt } from "@sigo/collab/schema";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import type { WorkspaceMutationContext, WorkspaceSystemTxContext } from "@sigo/workspaces/server";
import { z } from "zod";

import type { CommentRow, CommentSubject } from "../contract/comments.ts";
import { subjectKey, subjectFromKey } from "../contract/followers.ts";
import {
  MAX_UPDATE_EXCERPT_LENGTH,
  COMMENT_UPDATES_COLLECTION,
  type UpdateNews,
  type SubjectUpdate,
} from "../contract/updates.ts";
import { followSubject } from "./followers.ts";
import { markMentionSummary } from "./mention-outbox.ts";
import type { CommentContext } from "./subject.ts";
import { rankOf, reasonOf } from "./update-reasons.ts";
import { scheduleAlert, stopAlert } from "./waiting-alerts.ts";

// What is new for whom (ADR-0112). A row is written to the change log for its person only, and nobody
// else is told that it is theirs (ADR-0113).

const itemSchema = z.object({
  seq: z.number(),
  account_id: z.string(),
  subject_key: z.string(),
  kind: z.enum(["comment", "status", "owner", "review"]),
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
const touchedSchema = z.object({
  subject_key: z.string(),
  is_mention: z.number(),
  kind: itemSchema.shape.kind,
});

/** A comment that names somebody still does so, and nobody took it away. */
const IS_MENTION = `(i.is_mention = 1 AND EXISTS (
  SELECT 1 FROM comment_mentions m
  WHERE m.comment_id = i.comment_id AND m.kind = 'member' AND m.target_id = i.account_id
    AND m.is_current = 1
))`;

// In the order of the discussion, so that the first comment of a person is the first one they read.
const unreadItemsSql = (where: string) => `
  SELECT i.seq, i.account_id, i.subject_key, i.kind, i.comment_id, ${IS_MENTION} AS mentions,
         coalesce(c.author_id, i.actor_id) AS actor_id,
         CASE WHEN c.id IS NULL THEN i.actor_name ELSE c.author_name END AS actor_name,
         CASE WHEN c.id IS NULL THEN i.via ELSE c.via END AS via, c.excerpt, i.at
  FROM comment_update_items i
  LEFT JOIN comments c ON c.id = i.comment_id
  LEFT JOIN comments opening ON opening.id = c.thread_id
  WHERE ${where} AND i.read_by IS NULL AND i.hidden=0
    AND (i.comment_id = '' OR (c.id IS NOT NULL AND c.deleted_at IS NULL))
    AND (i.follows = 1 OR ${IS_MENTION})
  ORDER BY i.account_id, i.subject_key, opening.created_at, opening.id, c.created_at, c.id`;

function newsOf(item: Item): UpdateNews {
  const by = { actorId: item.actor_id, actorName: item.actor_name, via: item.via };
  return item.kind === "comment"
    ? { kind: "comment", ...by, commentId: item.comment_id, excerpt: item.excerpt ?? "" }
    : { kind: item.kind, ...by };
}

/** One row for each person and subject from their unread items. */
function rowsOf(raw: readonly Record<string, unknown>[]) {
  const rows: { readonly accountId: string; readonly update: SubjectUpdate }[] = [];
  let latest: Item | undefined;
  let through = 0;
  let since = 0;
  let firstCommentId: string | null = null;
  function finish() {
    if (!latest) return;
    const { account_id: accountId, subject_key: id, at } = latest;
    const news = newsOf(latest);
    const reason = reasonOf(latest);
    const waiting: SubjectUpdate["waiting"] = reason ? { reason, since } : null;
    rows.push({
      accountId,
      update: { id, subject: subjectFromKey(id), waiting, news, at, firstCommentId, through },
    });
  }
  for (const value of raw) {
    const item = itemSchema.parse(value);
    if (item.account_id !== latest?.account_id || item.subject_key !== latest.subject_key) {
      finish();
      latest = undefined;
      through = 0;
      since = 0;
      firstCommentId = null;
    }
    // What waits stands before ordinary news, and one reason before another.
    const reason = reasonOf(item);
    const previous = latest ? reasonOf(latest) : null;
    if (!latest || reason === previous) {
      since = latest ? Math.min(since, item.at) : item.at;
      if (!latest || item.seq > latest.seq) latest = item;
    } else if (rankOf(reason) > rankOf(previous)) {
      latest = item;
      since = item.at;
    }
    through = Math.max(through, item.seq);
    if (item.kind === "comment") firstCommentId ??= item.comment_id;
  }
  finish();
  return rows;
}

/** What is new for `accountId`, and nobody else's. */
export function readUpdates(tx: SqliteExecutor, accountId: string): SubjectUpdate[] {
  return rowsOf(tx.all(unreadItemsSql("i.account_id = ?"), accountId)).map(({ update }) => update);
}

export function readSubjectUnread(
  tx: SqliteExecutor,
  accountId: string,
  subject: CommentSubject,
  threadId?: string,
): {
  firstCommentId: string | null;
  through: number;
  comments: { id: string; through: number }[];
} | null {
  const items = tx.all(
    unreadItemsSql(
      "i.account_id = ? AND i.subject_key = ?" + (threadId ? " AND c.thread_id = ?" : ""),
    ),
    accountId,
    subjectKey(subject),
    ...(threadId ? [threadId] : []),
  );
  const update = rowsOf(items)[0]?.update;
  if (!update) return null;
  const comments = items
    .map((item) => itemSchema.parse(item))
    .filter(({ kind }) => kind === "comment")
    .map(({ comment_id: id, seq: through }) => ({ id, through }))
    .sort((a, b) => a.through - b.through);
  return { firstCommentId: update.firstCommentId, through: update.through, comments };
}

function readUpdatesOfSubject(tx: SqliteExecutor, key: string): ReadonlyMap<string, SubjectUpdate> {
  const rows = rowsOf(tx.all(unreadItemsSql("i.subject_key = ?"), key));
  return new Map(rows.map(({ accountId, update }) => [accountId, update]));
}

type Emitting = Pick<
  WorkspaceMutationContext,
  "tx" | "now" | "emitChange" | "nextCounter" | "scheduleAlarm"
>;

function emitUpdate(
  ctx: Pick<Emitting, "emitChange">,
  accountId: string,
  key: string,
  update: SubjectUpdate | undefined,
): void {
  ctx.emitChange({
    collection: COMMENT_UPDATES_COLLECTION,
    op: update ? "upsert" : "delete",
    entityId: key,
    payload: update ?? null,
    audienceAccountId: accountId,
    neverShared: true,
  });
}

/**
 * Call it before a write that may change what is new on a subject, and call what it returns after the write:
 * everyone whose row is another one gets it.
 */
export function watchUpdates(ctx: Emitting, subject: CommentSubject): () => void {
  const key = subjectKey(subject);
  const before = readUpdatesOfSubject(ctx.tx, key);
  return () => emitUpdates(ctx, key, before);
}

/** Gives everyone their row of a subject, except those who have the same one already. */
function emitUpdates(
  ctx: Emitting,
  key: string,
  before: ReadonlyMap<string, SubjectUpdate> = new Map(),
): void {
  const after = readUpdatesOfSubject(ctx.tx, key);
  for (const accountId of new Set([...before.keys(), ...after.keys()])) {
    const update = after.get(accountId);
    const known = before.get(accountId);
    if (JSON.stringify(update) === JSON.stringify(known)) continue;
    emitUpdate(ctx, accountId, key, update);
    if (isWaiting(known) || isWaiting(update)) markMentionSummary(ctx, accountId);
    if (isWaiting(known) && !isWaiting(update)) stopAlert(ctx, accountId, key);
  }
}

const isWaiting = (update: SubjectUpdate | undefined) => update?.waiting != null;

/** The waiting summary names its subject, so a new title is for everyone who is waited for there. */
export function announceSubjectTitle(ctx: Emitting, subject: CommentSubject): void {
  const key = subjectKey(subject);
  for (const [accountId, update] of readUpdatesOfSubject(ctx.tx, key))
    if (isWaiting(update)) markMentionSummary(ctx, accountId);
}

interface NewItem {
  readonly accountId: string;
  readonly key: string;
  readonly kind: Item["kind"];
  readonly commentId?: string;
  readonly follows: boolean;
  readonly isMention?: boolean;
  readonly knownStatusId?: string;
}

interface NewsAuthor {
  readonly actorId: string;
  readonly actorName: string | null;
  readonly via: string | null;
}

/** An item that is there already comes again as a new one. `by` is who caused what is not a comment. */
function addItem(ctx: Emitting, item: NewItem, by: NewsAuthor | null = null): void {
  const { accountId, key, kind, commentId = "" } = item;
  dropItem(ctx.tx, item);
  ctx.tx.run(
    `INSERT INTO comment_update_items
       (account_id, subject_key, kind, comment_id, follows, is_mention, actor_id, actor_name, via,
        known_status_id, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    accountId,
    key,
    kind,
    commentId,
    item.follows ? 1 : 0,
    item.isMention ? 1 : 0,
    by?.actorId ?? null,
    by?.actorName ?? null,
    by?.via ?? null,
    item.knownStatusId ?? null,
    ctx.now,
  );
  if (item.isMention || kind === "owner" || kind === "review") scheduleAlert(ctx, accountId, key);
}

function dropItem(
  tx: SqliteExecutor,
  { accountId, key, kind, commentId = "" }: Omit<NewItem, "follows">,
): void {
  tx.run(
    "DELETE FROM comment_update_items WHERE account_id = ? AND subject_key = ? AND kind = ? AND comment_id = ?",
    accountId,
    key,
    kind,
    commentId,
  );
}

function followersOf(tx: SqliteExecutor, key: string): ReadonlySet<string> {
  const rows = tx.all(
    "SELECT account_id FROM comment_followers WHERE subject_key = ? AND following = 1",
    key,
  );
  return new Set(rows.map((raw) => accountSchema.parse(raw).account_id));
}

/** Keeps how a comment starts beside its text. */
function writeExcerpt(tx: SqliteExecutor, { id, body }: CommentRow): void {
  const characters = Array.from(markdownExcerpt(body ?? ""));
  const isLong = characters.length > MAX_UPDATE_EXCERPT_LENGTH;
  const excerpt = isLong
    ? `${characters.slice(0, MAX_UPDATE_EXCERPT_LENGTH - 1).join("")}…`
    : characters.join("");
  tx.run("UPDATE comments SET excerpt = ? WHERE id = ?", excerpt, id);
}

/**
 * A new comment is news for everyone who follows the subject and everyone it names. What a person writes is
 * no news to them, except when a coding agent wrote it for them.
 */
export function recordCommentNews(
  ctx: WorkspaceMutationContext,
  comment: CommentRow,
  namedIds: readonly string[],
): void {
  const { subject, authorId, via } = comment;
  const key = subjectKey(subject);
  const followers = followersOf(ctx.tx, key);
  writeExcerpt(ctx.tx, comment);
  for (const accountId of new Set([...followers, ...namedIds])) {
    if (accountId === authorId && via === null) continue;
    addItem(ctx, {
      accountId,
      key,
      kind: "comment",
      commentId: comment.id,
      follows: followers.has(accountId),
      isMention: namedIds.includes(accountId),
    });
  }
  // Whoever answers a thread has dealt with what was said in it.
  if (via === null)
    ctx.tx.run(
      `UPDATE comment_update_items SET read_by = ?, read_at = ?
       WHERE account_id = ? AND subject_key = ? AND read_by IS NULL
         AND comment_id IN (SELECT id FROM comments WHERE thread_id = ?)`,
      ctx.mutationId,
      ctx.now,
      authorId,
      key,
      comment.threadId,
    );
}

/** An edit is news only for the people it names for the first time. */
export function recordEditNews(
  ctx: CommentContext,
  comment: CommentRow,
  namedIds: readonly string[],
): void {
  const { id, subject, authorId } = comment;
  const key = subjectKey(subject);
  writeExcerpt(ctx.tx, comment);
  const followers = followersOf(ctx.tx, key);
  for (const accountId of namedIds) {
    if (accountId === authorId && !ctx.via) continue;
    addItem(ctx, {
      accountId,
      key,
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
  via: string | null,
): void {
  const subject = { kind: "task", id: taskId } as const;
  const key = subjectKey(subject);
  const { status, owner } = change;
  if (!status && !owner) return;
  if (owner?.to) followSubject(ctx, subject, owner.to);
  const announce = watchUpdates(ctx, subject);
  const by = { actorId: ctx.actorAccountId, actorName: ctx.actorName, via };
  const followers = followersOf(ctx.tx, key);
  for (const accountId of status ? followers : []) {
    const known = knownStatus(ctx.tx, accountId, key) ?? status?.from;
    // Whoever changes the status knows it, and one that is back where it was is no news.
    if (accountId === ctx.actorAccountId || known === status?.to || known === undefined)
      dropItem(ctx.tx, { accountId, key, kind: "status" });
    else addItem(ctx, { accountId, key, kind: "status", follows: true, knownStatusId: known }, by);
  }
  if (owner?.from) dropItem(ctx.tx, { accountId: owner.from, key, kind: "owner" });
  if (owner?.to && owner.to !== ctx.actorAccountId && followers.has(owner.to))
    addItem(ctx, { accountId: owner.to, key, kind: "owner", follows: true }, by);
  announce();
}

/**
 * Whose decision a Task waits for, or nobody's. It is there until the person decides and never goes by
 * being read (ADR-0125). A person hears of the work of their own agent.
 */
export function setReviewWaiting(
  ctx: Emitting,
  taskId: string,
  review: {
    readonly accountId: string | null;
    readonly by: NewsAuthor;
    /** Another result waits than the one that the person was told of. */
    readonly isNew: boolean;
  },
): void {
  const subject = { kind: "task", id: taskId } as const;
  const key = subjectKey(subject);
  const waited = ctx.tx
    .all(
      "SELECT account_id FROM comment_update_items WHERE subject_key = ? AND kind = 'review'",
      key,
    )
    .map((raw) => accountSchema.parse(raw).account_id);
  const announce = watchUpdates(ctx, subject);
  for (const accountId of waited)
    if (accountId !== review.accountId) dropItem(ctx.tx, { accountId, key, kind: "review" });
  if (review.accountId !== null && (review.isNew || !waited.includes(review.accountId))) {
    addItem(ctx, { accountId: review.accountId, key, kind: "review", follows: true }, review.by);
  }
  announce();
}

/** The status that a person saw last, while a change of it is still unread. */
function knownStatus(tx: SqliteExecutor, accountId: string, key: string): string | undefined {
  const raw = tx.get(
    `SELECT known_status_id FROM comment_update_items
     WHERE account_id = ? AND subject_key = ? AND kind = 'status' AND read_by IS NULL`,
    accountId,
    key,
  );
  return raw && z.object({ known_status_id: z.string() }).parse(raw).known_status_id;
}

/** Tells a person what is left of the rows of these subjects, after `rawItems` of theirs were touched. */
export function emitUpdatesOf(
  ctx: Emitting,
  accountId: string,
  rawItems: readonly Record<string, unknown>[],
  deviceId?: string,
): void {
  const touched = rawItems.map((raw) => touchedSchema.parse(raw));
  const keys = [...new Set(touched.map(({ subject_key }) => subject_key))];
  const rows = ctx.tx.all(
    unreadItemsSql("i.account_id = ? AND i.subject_key IN (SELECT value FROM json_each(?))"),
    accountId,
    JSON.stringify(keys),
  );
  const left = new Map(rowsOf(rows).map(({ update }) => [update.id, update]));
  for (const key of keys) {
    const update = left.get(key);
    emitUpdate(ctx, accountId, key, update);
    if (!isWaiting(update)) stopAlert(ctx, accountId, key, deviceId);
  }
  if (
    touched.some(
      ({ is_mention, kind }) => is_mention === 1 || kind === "owner" || kind === "review",
    )
  )
    markMentionSummary(ctx, accountId);
}

/** Nothing waits for a person who left, also when they come back. */
export function forgetUpdates(ctx: WorkspaceSystemTxContext, accountId: string): void {
  const forgotten = ctx.tx.all(
    "DELETE FROM comment_update_items WHERE account_id = ? RETURNING subject_key, is_mention, kind",
    accountId,
  );
  emitUpdatesOf(ctx, accountId, forgotten);
}

/** Keep unread items in the trash but remove them from replicas until restoration. */
export function setUpdatesHidden(ctx: Emitting, subject: CommentSubject, hidden: boolean): void {
  const announce = watchUpdates(ctx, subject);
  ctx.tx.run(
    "UPDATE comment_update_items SET hidden=? WHERE subject_key=?",
    hidden ? 1 : 0,
    subjectKey(subject),
  );
  announce();
}
