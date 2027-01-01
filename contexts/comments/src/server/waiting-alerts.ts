import { markdownExcerpt } from "@sigo/collab/schema";
import type { NamespaceMigrationSet, SqliteExecutor } from "@sigo/sqlite-store";
import type { WorkspaceHookContext, WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import type { CommentSubject } from "../contract/comments.ts";
import { subjectFromKey } from "../contract/followers.ts";
import type { DescribeSubject } from "./mention-summary.ts";

const ALARM = "comments:waiting";
const DELAY = 10_000;
const RETRY = 30_000;
const LIFETIME = 24 * 60 * 60 * 1000;

export const waitingAlertMigrations: NamespaceMigrationSet = {
  namespace: "waiting",
  prefix: "waiting_",
  migrations: [
    {
      version: 1,
      name: "waiting_alerts",
      sql: `CREATE TABLE waiting_alerts (
      account_id TEXT NOT NULL, subject_key TEXT NOT NULL, through INTEGER NOT NULL,
      due INTEGER, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      sent_through INTEGER, PRIMARY KEY(account_id, subject_key)
    ) WITHOUT ROWID;`,
    },
    {
      version: 2,
      name: "mention_withdrawals",
      sql: `ALTER TABLE waiting_alerts ADD COLUMN announced TEXT;
      ALTER TABLE waiting_alerts ADD COLUMN withdrawal_device TEXT;`,
    },
  ],
};

export interface WaitingAlert {
  readonly workspaceId: string;
  readonly accountId: string;
  readonly taskId: string | null;
  readonly documentId?: string;
  readonly through: number;
  readonly state: "blocked" | "handled";
  readonly deviceId?: string;
  readonly title: string;
  readonly reason: "mention" | "assignment" | "review";
  readonly commentId: string | null;
  readonly author: string;
  readonly text: string;
}

export type SendAlert = (alert: WaitingAlert) => Promise<void>;

type AlertContext = Pick<WorkspaceMutationContext, "tx" | "now" | "scheduleAlarm">;

function nextDue(tx: SqliteExecutor) {
  return z
    .object({ due: z.number().nullable() })
    .parse(tx.get("SELECT min(due) AS due FROM waiting_alerts")).due;
}

export function scheduleAlert(ctx: AlertContext, accountId: string, key: string): void {
  const due = ctx.now + DELAY;
  ctx.tx.run(
    `INSERT INTO waiting_alerts(account_id,subject_key,through,due,expires)
     SELECT ?,?,max(seq),?,? FROM comment_update_items WHERE account_id=? AND subject_key=?
     ON CONFLICT(account_id,subject_key) DO UPDATE SET
       through=excluded.through, withdrawal_device=NULL,
       due=CASE WHEN withdrawal_device IS NULL THEN coalesce(due,excluded.due) ELSE excluded.due END,
       expires=CASE WHEN due IS NULL OR withdrawal_device IS NOT NULL THEN excluded.expires ELSE expires END,
       attempts=CASE WHEN due IS NULL OR withdrawal_device IS NOT NULL THEN 0 ELSE attempts END`,
    accountId,
    key,
    due,
    ctx.now + LIFETIME,
    accountId,
    key,
  );
  ctx.scheduleAlarm(ALARM, nextDue(ctx.tx) ?? due);
}

/** Cancel even an undelivered alert so Undo and restoration cannot revive it. */
export function stopAlert(
  ctx: AlertContext,
  accountId: string,
  key: string,
  deviceId?: string,
): void {
  const pending = ctx.tx.get(
    `UPDATE waiting_alerts SET due=CASE WHEN announced IS NULL THEN NULL ELSE ? END,
       withdrawal_device=CASE WHEN announced IS NULL THEN NULL ELSE ? END,
       sent_through=through
     WHERE account_id=? AND subject_key=? AND withdrawal_device IS NULL
     RETURNING due`,
    ctx.now,
    deviceId ?? "",
    accountId,
    key,
  );
  if (pending?.due != null) ctx.scheduleAlarm(ALARM, ctx.now);
}

export async function stopWorkspaceAlerts(ctx: WorkspaceHookContext): Promise<void> {
  await ctx.runSystemTransaction((system) => {
    const targets = system.tx.all("SELECT account_id, subject_key FROM waiting_alerts");
    for (const raw of targets) {
      const { account_id, subject_key } = pendingSchema
        .pick({ account_id: true, subject_key: true })
        .parse(raw);
      stopAlert(system, account_id, subject_key);
    }
  });
}

const bundleSchema = z.object({
  through: z.number(),
  title: z.string(),
  author: z.string(),
});
const announcementSchema = z.union([
  z
    .object({ key: z.string(), commentId: z.string(), author: z.string() })
    .transform(({ key, author, commentId }) => ({
      title: author + " in " + key,
      reason: "mention" as const,
      author,
      commentId,
      bundle: undefined,
    })),
  z
    .object({
      title: z.string(),
      reason: z.enum(["mention", "assignment", "review"]),
      author: z.string(),
      commentId: z.string().nullable(),
      batchThrough: z.number().optional(),
      bundle: bundleSchema.optional(),
    })
    .transform(({ batchThrough, bundle, ...target }) => ({
      ...target,
      bundle: batchThrough
        ? { through: batchThrough, title: target.title, author: target.author }
        : bundle,
    })),
]);
const pendingSchema = z.object({
  account_id: z.string(),
  subject_key: z.string(),
  through: z.number(),
  sent_through: z.number().nullable(),
  attempts: z.number(),
  expires: z.number(),
  announced: z.string().nullable(),
  withdrawal_device: z.string().nullable(),
});

function currentAlert(tx: SqliteExecutor, pending: z.infer<typeof pendingSchema>) {
  const row = tx.get(
    `SELECT c.id, coalesce(c.author_name,i.actor_name) AS author_name, coalesce(c.via,i.via) AS via, c.body, i.kind, i.seq FROM comment_update_items i
     LEFT JOIN comments c ON c.id=i.comment_id
     LEFT JOIN comment_mentions m ON m.comment_id=c.id AND m.kind='member'
       AND m.target_id=i.account_id AND m.is_current=1
     JOIN ws_roster r ON r.account_id=i.account_id AND r.paused=0
     WHERE i.account_id=? AND i.subject_key=? AND i.read_by IS NULL AND i.hidden=0
       AND (i.kind IN ('owner','review') OR (i.is_mention=1 AND m.comment_id IS NOT NULL AND c.deleted_at IS NULL))
       AND i.seq>? AND i.seq<=? ORDER BY i.is_mention DESC, i.kind = 'review' DESC, i.seq DESC LIMIT 1`,
    pending.account_id,
    pending.subject_key,
    pending.sent_through ?? 0,
    pending.through,
  );
  return (
    row &&
    z
      .object({
        id: z.string().nullable(),
        author_name: z.string().nullable(),
        via: z.string().nullable(),
        body: z.string().nullable(),
        kind: z.string(),
        seq: z.number(),
      })
      .parse(row)
  );
}

type Pending = z.infer<typeof pendingSchema>;

function prepare(ctx: WorkspaceHookContext, row: Pending, describeSubject: DescribeSubject) {
  const subject = subjectFromKey(row.subject_key);
  const display = describeSubject(ctx.store, subject);
  const item = currentAlert(ctx.store, row);
  if (!display || !item || ctx.now >= row.expires) return null;
  const key = display.kind === "task" ? ctx.workspaceKey + "-" + display.number : display.title;
  const name = item.author_name ?? "Workspace member";
  const isReview = item.kind === "review";
  // The agent did the work, and the person who reads this is often the one whose agent it is.
  const author = item.via ? (isReview ? item.via : name + " via " + item.via) : name;
  const reason = item.id
    ? ("mention" as const)
    : isReview
      ? ("review" as const)
      : ("assignment" as const);
  const did = { mention: " in ", review: " delivered ", assignment: " gave you " }[reason];
  return {
    subject,
    through: item.seq,
    text: item.body?.split("\n").map(markdownExcerpt).join("\n") ?? display.title,
    announcement: {
      title: author + did + key,
      reason,
      commentId: item.id,
      author,
    },
  };
}

type Due = { row: Pending; alert: NonNullable<ReturnType<typeof prepare>> };

function pushTarget(subject: CommentSubject | null) {
  return subject?.kind === "document"
    ? { taskId: null, documentId: subject.id }
    : { taskId: subject?.id ?? null };
}

function previousTarget(row: Pending) {
  return row.announced ? announcementSchema.parse(JSON.parse(row.announced)) : undefined;
}

function retryTarget(row: Pending) {
  return row.attempts ? previousTarget(row) : undefined;
}

async function withdraw(ctx: WorkspaceHookContext, send: SendAlert, row: Pending) {
  const previous = previousTarget(row);
  if (!previous) return;
  const { bundle, ...target } = previous;
  const handled = {
    workspaceId: ctx.workspaceId,
    accountId: row.account_id,
    state: "handled" as const,
    text: "",
    ...(row.withdrawal_device && { deviceId: row.withdrawal_device }),
  };
  if (target.reason !== "assignment" || !bundle) {
    await send({
      ...handled,
      ...pushTarget(subjectFromKey(row.subject_key)),
      through: row.through,
      ...target,
    }).catch(() => undefined);
  }
  // Only the last subject in the bundle can withdraw the shared notification.
  if (
    bundle &&
    !ctx.store.get(
      `SELECT 1 FROM waiting_alerts WHERE account_id=? AND withdrawal_device IS NULL
     AND (json_extract(announced,'$.batchThrough') IS NOT NULL OR json_extract(announced,'$.bundle') IS NOT NULL) LIMIT 1`,
      row.account_id,
    )
  ) {
    await send({
      ...handled,
      ...bundle,
      taskId: null,
      reason: "assignment",
      commentId: null,
    }).catch(() => undefined);
  }
}

async function deliver(ctx: WorkspaceHookContext, send: SendAlert, group: Due[]) {
  const first = group[0];
  if (!first) return;
  const { row, alert } = first;
  const previous = retryTarget(row);
  // A retry keeps the original identity even when some subjects have been read.
  const batchThrough =
    (previous?.reason === "assignment" ? previous.bundle?.through : undefined) ??
    (group.length > 1 ? Math.max(...group.map(({ alert }) => alert.through)) : undefined);
  const batch = batchThrough !== undefined;
  const authors = new Set(group.map(({ alert }) => alert.announcement.author));
  const author = authors.size === 1 ? alert.announcement.author : "Workspace members";
  const announcement = batch
    ? {
        ...alert.announcement,
        author,
        title: previous?.bundle ? previous.title : author + " gave you " + group.length + " Tasks",
      }
    : alert.announcement;
  // Persist the target before crossing the network. A read during an in-flight
  // send must also withdraw a partially delivered alert.
  const current = await ctx.runSystemTransaction(({ tx }) =>
    group.filter(({ row }) =>
      tx.get(
        `UPDATE waiting_alerts SET announced=?
       WHERE account_id=? AND subject_key=? AND through=? AND withdrawal_device IS NULL
       RETURNING through`,
        JSON.stringify({
          ...announcement,
          // A later mention has its own collapse key. Keep the assignment's target as well.
          bundle: batch
            ? { through: batchThrough, title: announcement.title, author }
            : previousTarget(row)?.bundle,
        }),
        row.account_id,
        row.subject_key,
        row.through,
      ),
    ),
  );
  if (!current.length) return;
  let retry = false;
  try {
    await send({
      ...announcement,
      accountId: row.account_id,
      workspaceId: ctx.workspaceId,
      ...pushTarget(batch ? null : alert.subject),
      through: batchThrough ?? alert.through,
      state: "blocked",
      text: batch ? "Open Needs you in " + ctx.workspaceKey + "." : alert.text,
    });
  } catch {
    retry = true;
  }
  await ctx.runSystemTransaction(({ tx, now }) => {
    for (const { row, alert } of current) {
      const next = now + RETRY * 2 ** row.attempts;
      tx.run(
        `UPDATE waiting_alerts SET due=?, attempts=attempts+1
         WHERE account_id=? AND subject_key=? AND through=? AND withdrawal_device IS NULL`,
        retry && next < row.expires ? next : null,
        row.account_id,
        row.subject_key,
        row.through,
      );
      // Keep a newer wake-up and still remember the earlier accepted item.
      if (!retry)
        tx.run(
          `UPDATE waiting_alerts SET sent_through=max(coalesce(sent_through,0),?)
         WHERE account_id=? AND subject_key=?`,
          alert.through,
          row.account_id,
          row.subject_key,
        );
    }
  });
}

export async function sendDueAlerts(
  ctx: WorkspaceHookContext,
  send: SendAlert,
  describeSubject: DescribeSubject,
): Promise<void> {
  const pending = ctx.store.all("SELECT * FROM waiting_alerts WHERE due<=?", ctx.now);
  // Keep a wake-up across the provider call, even if the object stops mid-send.
  if (pending.length) await ctx.scheduleAlarm(ALARM, ctx.now + RETRY);
  const assignments = new Map<string, Due[]>();
  for (const raw of pending) {
    const row = pendingSchema.parse(raw);
    if (row.withdrawal_device !== null) {
      await withdraw(ctx, send, row);
      await ctx.runSystemTransaction(({ tx }) => {
        tx.run(
          `DELETE FROM waiting_alerts WHERE account_id=? AND subject_key=? AND withdrawal_device IS NOT NULL`,
          row.account_id,
          row.subject_key,
        );
      });
      continue;
    }
    const alert = prepare(ctx, row, describeSubject);
    if (!alert) {
      await ctx.runSystemTransaction(({ tx }) => {
        tx.run(
          `UPDATE waiting_alerts SET due=NULL WHERE account_id=? AND subject_key=? AND through=? AND withdrawal_device IS NULL`,
          row.account_id,
          row.subject_key,
          row.through,
        );
      });
    } else if (alert.announcement.reason !== "assignment") {
      await deliver(ctx, send, [{ row, alert }]);
    } else {
      const previous = retryTarget(row);
      const key = JSON.stringify([
        row.account_id,
        previous?.bundle?.through,
        previous && !previous.bundle ? row.subject_key : null,
      ]);
      const group = assignments.get(key) ?? [];
      group.push({ row, alert });
      assignments.set(key, group);
    }
  }
  for (const group of assignments.values()) await deliver(ctx, send, group);
  await ctx.runSystemTransaction((system) => {
    const due = nextDue(system.tx);
    if (due === null) system.cancelAlarm(ALARM);
    else system.scheduleAlarm(ALARM, due);
  });
}
