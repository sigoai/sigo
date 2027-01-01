import type { SqliteExecutor } from "@sigo/sqlite-store";
import type { StoredWaiting, WaitingSummary } from "@sigo/workspaces/contract";
import type { WorkspaceHookContext } from "@sigo/workspaces/server";
import { z } from "zod";

import type { CommentSubject } from "../contract/comments.ts";
import { markMentionSummary, MENTION_SUMMARY_ALARM } from "./mention-outbox.ts";
import { readUpdates } from "./updates.ts";

// Who waits for a person in a Workspace that they do not have open (ADR-0112). The store decides it; what
// it publishes here is a copy for the account Inbox.

const RETRY_MS = 30_000;

const outboxSchema = z.object({ account_id: z.string(), revision: z.number() });
const accountSchema = z.object({ account_id: z.string() });

export type DescribeSubject = (
  tx: SqliteExecutor,
  subject: CommentSubject,
) => StoredWaiting["subject"] | null;

export interface MentionSummary {
  readonly accountId: string;
  readonly revision: number;
  readonly waiting: WaitingSummary | null;
}

export type PublishMentionSummaries = (
  workspaceId: string,
  summaries: readonly MentionSummary[],
) => Promise<void>;

/** A Workspace that is back has no summaries: they went when it was deleted. */
export async function markAllMentionSummaries(ctx: WorkspaceHookContext): Promise<void> {
  await ctx.runSystemTransaction((system) => {
    const waiting = system.tx.all(
      "SELECT DISTINCT account_id FROM comment_update_items WHERE (is_mention = 1 OR kind IN ('owner', 'review')) AND read_by IS NULL",
    );
    for (const raw of waiting) markMentionSummary(system, accountSchema.parse(raw).account_id);
  });
}

function readWaitingSummary(
  tx: SqliteExecutor,
  accountId: string,
  describe: DescribeSubject,
): WaitingSummary | null {
  const items: StoredWaiting[] = [];
  for (const { subject, waiting, news, at } of readUpdates(tx, accountId)) {
    if (!waiting) continue;
    const display = describe(tx, subject);
    if (!display) continue;
    const { actorId, via } = news;
    const shared = { actorId, via, at, since: waiting.since };
    if (waiting.reason === "mention" && news.kind === "comment") {
      items.push({ ...shared, subject: display, commentId: news.commentId, excerpt: news.excerpt });
    } else if (waiting.reason !== "mention" && display.kind === "task") {
      items.push({
        ...shared,
        subject: display,
        reason: waiting.reason,
        commentId: null,
        excerpt: "",
      });
    }
  }
  items.sort((a, b) => a.since - b.since);
  return items.length ? { total: items.length, items: items.slice(0, 50) } : null;
}

/** Publishes what is out of date. What fails stays noted, and the alarm rings again. */
export async function publishMentionSummaries(
  ctx: WorkspaceHookContext,
  publish: PublishMentionSummaries,
  describe: DescribeSubject,
): Promise<void> {
  const noted = ctx.store
    .all("SELECT account_id, revision FROM comment_mention_outbox")
    .map((raw) => outboxSchema.parse(raw));
  if (noted.length === 0) return;
  const summaries = noted.map(({ account_id: accountId, revision }) => ({
    accountId,
    revision,
    waiting: readWaitingSummary(ctx.store, accountId, describe),
  }));
  // Before the write, so that it is also there when this object stops in the middle of it.
  await ctx.scheduleAlarm(MENTION_SUMMARY_ALARM, ctx.now + RETRY_MS);
  try {
    await publish(ctx.workspaceId, summaries);
  } catch (error) {
    console.warn("Mention summaries will be published again", {
      workspaceId: ctx.workspaceId,
      error,
    });
    return;
  }
  await ctx.runSystemTransaction((system) => {
    for (const { accountId, revision } of summaries)
      system.tx.run(
        "DELETE FROM comment_mention_outbox WHERE account_id = ? AND revision = ?",
        accountId,
        revision,
      );
    // Something may have changed during the write.
    if (system.tx.get("SELECT 1 FROM comment_mention_outbox LIMIT 1"))
      system.scheduleAlarm(MENTION_SUMMARY_ALARM, system.now);
    else system.cancelAlarm(MENTION_SUMMARY_ALARM);
  });
}
