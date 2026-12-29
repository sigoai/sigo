import { markdownExcerpt } from "@sigo/collab/schema";
import type { NamespaceMigrationSet, SqliteExecutor } from "@sigo/sqlite-store";
import type { WorkspaceHookContext, WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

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
  ],
};

export interface MentionAlert {
  readonly workspaceId: string;
  readonly accountId: string;
  readonly taskId: string;
  readonly key: string;
  readonly commentId: string;
  readonly author: string;
  readonly text: string;
}

export type SendMention = (alert: MentionAlert) => Promise<void>;

function nextDue(tx: SqliteExecutor) {
  return z
    .object({ due: z.number().nullable() })
    .parse(tx.get("SELECT min(due) AS due FROM waiting_alerts")).due;
}

export function scheduleMention(
  ctx: WorkspaceMutationContext,
  accountId: string,
  key: string,
): void {
  const due = ctx.now + DELAY;
  ctx.tx.run(
    `INSERT INTO waiting_alerts(account_id,subject_key,through,due,expires)
     SELECT ?,?,max(seq),?,? FROM comment_update_items WHERE account_id=? AND subject_key=?
     ON CONFLICT(account_id,subject_key) DO UPDATE SET
       through=excluded.through, due=coalesce(due,excluded.due),
       expires=CASE WHEN due IS NULL THEN excluded.expires ELSE expires END,
       attempts=CASE WHEN due IS NULL THEN 0 ELSE attempts END`,
    accountId,
    key,
    due,
    ctx.now + LIFETIME,
    accountId,
    key,
  );
  ctx.scheduleAlarm(ALARM, nextDue(ctx.tx) ?? due);
}

const pendingSchema = z.object({
  account_id: z.string(),
  subject_key: z.string(),
  through: z.number(),
  sent_through: z.number().nullable(),
  attempts: z.number(),
  expires: z.number(),
});

function currentMention(tx: SqliteExecutor, pending: z.infer<typeof pendingSchema>) {
  const row = tx.get(
    `SELECT c.id, c.author_name, c.via, c.body, i.seq FROM comment_update_items i
     JOIN comments c ON c.id=i.comment_id
     JOIN comment_mentions m ON m.comment_id=c.id AND m.kind='member'
       AND m.target_id=i.account_id AND m.is_current=1
     JOIN ws_roster r ON r.account_id=i.account_id
     WHERE i.account_id=? AND i.subject_key=? AND i.is_mention=1
       AND i.read_by IS NULL AND i.hidden=0 AND c.deleted_at IS NULL
       AND i.seq>? AND i.seq<=? ORDER BY i.seq DESC LIMIT 1`,
    pending.account_id,
    pending.subject_key,
    pending.sent_through ?? 0,
    pending.through,
  );
  return (
    row &&
    z
      .object({
        id: z.string(),
        author_name: z.string().nullable(),
        via: z.string().nullable(),
        body: z.string(),
        seq: z.number(),
      })
      .parse(row)
  );
}

export async function sendDueMentions(
  ctx: WorkspaceHookContext,
  send: SendMention,
  taskKey: (taskId: string) => string | null,
): Promise<void> {
  const pending = ctx.store.all("SELECT * FROM waiting_alerts WHERE due<=?", ctx.now);
  if (!pending.length) return;
  // Keep a wake-up across the provider call, even if the object stops mid-send.
  await ctx.scheduleAlarm(ALARM, ctx.now + RETRY);
  for (const raw of pending) {
    const row = pendingSchema.parse(raw);
    const taskId = row.subject_key.slice("task:".length);
    const key = taskKey(taskId);
    const mention = currentMention(ctx.store, row);
    let retry = false;
    let sent = row.sent_through;
    if (key && mention && ctx.now < row.expires) {
      const name = mention.author_name ?? "Workspace member";
      try {
        await send({
          workspaceId: ctx.workspaceId,
          accountId: row.account_id,
          taskId,
          key,
          commentId: mention.id,
          author: mention.via ? name + " via " + mention.via : name,
          text: mention.body.split("\n").map(markdownExcerpt).join("\n"),
        });
        sent = mention.seq;
      } catch {
        retry = true;
      }
    }
    await ctx.runSystemTransaction(({ tx, now }) => {
      const next = now + RETRY * 2 ** row.attempts;
      tx.run(
        `UPDATE waiting_alerts SET due=?, attempts=attempts+1
         WHERE account_id=? AND subject_key=? AND through=?`,
        retry && next < row.expires ? next : null,
        row.account_id,
        row.subject_key,
        row.through,
      );
      // A newer mention can arrive during the provider call. Keep its wake-up and
      // still remember that the earlier one was accepted.
      if (sent !== null)
        tx.run(
          `UPDATE waiting_alerts SET sent_through=max(coalesce(sent_through,0),?)
         WHERE account_id=? AND subject_key=?`,
          sent,
          row.account_id,
          row.subject_key,
        );
    });
  }
  await ctx.runSystemTransaction((system) => {
    const due = nextDue(system.tx);
    if (due === null) system.cancelAlarm(ALARM);
    else system.scheduleAlarm(ALARM, due);
  });
}
