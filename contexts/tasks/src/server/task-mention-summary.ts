import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  WAITING_MENTIONS_MAX,
  type WaitingMention,
  type WaitingMentionSummary,
} from "@sigo/workspaces/contract";
import type { WorkspaceHookContext } from "@sigo/workspaces/server";
import { z } from "zod";

import { markMentionSummary, MENTION_SUMMARY_ALARM } from "./task-mention-outbox.ts";
import { readTaskUpdates } from "./task-updates.ts";

// Who waits for a person in a Workspace that they do not have open (ADR-0112). The store decides it; what
// it publishes here is a copy for the account Inbox.

const RETRY_MS = 30_000;

const outboxSchema = z.object({ account_id: z.string(), revision: z.number() });
const accountSchema = z.object({ account_id: z.string() });
const taskSchema = z.object({ number: z.number(), title: z.string() });

export interface MentionSummary {
  readonly accountId: string;
  readonly revision: number;
  /** The Tasks where somebody waits, the longest wait first. Null when nobody waits. */
  readonly mention: WaitingMentionSummary | null;
}

export type PublishMentionSummaries = (
  workspaceId: string,
  summaries: readonly MentionSummary[],
) => Promise<void>;

/** A Workspace that is back has no summaries: they went when it was deleted. */
export async function markAllMentionSummaries(ctx: WorkspaceHookContext): Promise<void> {
  await ctx.runSystemTransaction((system) => {
    const waiting = system.tx.all(
      "SELECT DISTINCT account_id FROM task_update_items WHERE is_mention = 1 AND read_by IS NULL",
    );
    for (const raw of waiting) markMentionSummary(system, accountSchema.parse(raw).account_id);
  });
}

function readWaitingMentions(tx: SqliteExecutor, accountId: string): WaitingMentionSummary | null {
  const [longest, ...later] = readTaskUpdates(tx, accountId)
    .flatMap(({ id, mentionedAt, news, at }): WaitingMention[] => {
      if (mentionedAt === null || news.kind !== "comment") return [];
      const { actorId, via, commentId, excerpt } = news;
      const task = taskSchema.parse(tx.get("SELECT number, title FROM tasks WHERE id = ?", id));
      return [
        {
          taskNumber: task.number,
          taskTitle: task.title,
          commentId,
          actorId,
          via,
          excerpt,
          at,
          since: mentionedAt,
        },
      ];
    })
    .toSorted((a, b) => a.since - b.since)
    .slice(0, WAITING_MENTIONS_MAX);
  if (!longest) return null;
  return { ...longest, ...(later.length > 0 && { later }) };
}

/** Publishes what is out of date. What fails stays noted, and the alarm rings again. */
export async function publishMentionSummaries(
  ctx: WorkspaceHookContext,
  publish: PublishMentionSummaries,
): Promise<void> {
  const noted = ctx.store
    .all("SELECT account_id, revision FROM task_mention_outbox")
    .map((raw) => outboxSchema.parse(raw));
  if (noted.length === 0) return;
  const summaries = noted.map(({ account_id: accountId, revision }) => ({
    accountId,
    revision,
    mention: readWaitingMentions(ctx.store, accountId),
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
        "DELETE FROM task_mention_outbox WHERE account_id = ? AND revision = ?",
        accountId,
        revision,
      );
    // Something may have changed during the write.
    if (system.tx.get("SELECT 1 FROM task_mention_outbox LIMIT 1"))
      system.scheduleAlarm(MENTION_SUMMARY_ALARM, system.now);
    else system.cancelAlarm(MENTION_SUMMARY_ALARM);
  });
}
