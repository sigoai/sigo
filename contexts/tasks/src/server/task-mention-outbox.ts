import type { WorkspaceMutationContext } from "@sigo/workspaces/server";

// Whose summary for the account Inbox is out of date (ADR-0112). It is noted in the transaction that made
// it so, and the alarm publishes it after the commit.

export const TASK_MENTION_OUTBOX_SQL = `
  CREATE TABLE task_mention_outbox (
    account_id TEXT PRIMARY KEY,
    -- Rises with every change in this Workspace, so that a late write never wins over a newer one.
    revision INTEGER NOT NULL
  );
`;
export const MENTION_SUMMARY_ALARM = "tasks:mention-summary";
const REVISION_COUNTER = "task_mention_summary";
/** The summary of this person is out of date once this transaction commits. */
export function markMentionSummary(
  ctx: Pick<WorkspaceMutationContext, "tx" | "now" | "nextCounter" | "scheduleAlarm">,
  accountId: string,
): void {
  ctx.tx.run(
    `INSERT INTO task_mention_outbox (account_id, revision) VALUES (?, ?)
     ON CONFLICT (account_id) DO UPDATE SET revision = excluded.revision`,
    accountId,
    ctx.nextCounter(REVISION_COUNTER),
  );
  ctx.scheduleAlarm(MENTION_SUMMARY_ALARM, ctx.now);
}
