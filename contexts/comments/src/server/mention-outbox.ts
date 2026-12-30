import type { WorkspaceMutationContext } from "@sigo/workspaces/server";

// Whose summary for the account Inbox is out of date (ADR-0112). It is noted in the transaction that made
// it so, and the alarm publishes it after the commit.

export const MENTION_SUMMARY_ALARM = "comments:mention-summary";
const REVISION_COUNTER = "comment_mention_summary";
/** The summary of this person is out of date once this transaction commits. */
export function markMentionSummary(
  ctx: Pick<WorkspaceMutationContext, "tx" | "now" | "nextCounter" | "scheduleAlarm">,
  accountId: string,
): void {
  ctx.tx.run(
    `INSERT INTO comment_mention_outbox (account_id, revision) VALUES (?, ?)
     ON CONFLICT (account_id) DO UPDATE SET revision = excluded.revision`,
    accountId,
    ctx.nextCounter(REVISION_COUNTER),
  );
  ctx.scheduleAlarm(MENTION_SUMMARY_ALARM, ctx.now);
}
