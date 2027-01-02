import type { z } from "zod";

import type { beforeSchema } from "./workspace-grant-state.ts";

export function erasedAccounts(sql: SqlStorage) {
  return sql
    .exec<{ actor: string }>(
      `SELECT DISTINCT c.actor FROM grant_log c JOIN grant_log i ON i.seq=c.seq-1
       WHERE c.operation='purge' AND c.event='commit' AND c.actor IS NOT NULL AND i.state<>c.state`,
    )
    .toArray()
    .map((r) => r.actor);
}

export function scrubGrants<T extends z.infer<typeof beforeSchema>>(
  grants: T,
  actors: string[],
): T {
  const gone = new Set(actors);
  return {
    ...grants,
    owner: gone.has(grants.owner) ? "[erased]" : grants.owner,
    members: grants.members.filter((m) => !gone.has(m.accountId)),
    pending: grants.pending.filter((p) => !gone.has(p.accountId)),
    offers: grants.offers.filter((o) => !gone.has(o.from) && !gone.has(o.to)),
    invitations: grants.invitations.filter((i) => !gone.has(i.by)),
  };
}

// Keep Workspace contributions and former-member attribution. Private Views,
// Project pins, their sync receipts, and the notification inbox belong to the Account.
export const personalColumns = new Map([
  ["task_views", "created_by"],
  ["project_pins", "account_id"],
  ["ws_roster", "account_id"],
  ["ws_changes", "audience_account_id"],
  ["ws_mutations", "actor_account_id"],
  ["comment_followers", "account_id"],
  ["comment_update_items", "account_id"],
  ["comment_mention_outbox", "account_id"],
]);

export function scrubStore(storage: DurableObjectStorage, actors: string[]) {
  const sql = storage.sql;
  storage.transactionSync(() => {
    const available = new Set(
      sql
        .exec("SELECT name FROM sqlite_master WHERE type='table'")
        .toArray()
        .map((r) => r.name),
    );
    for (const [name, column] of personalColumns) {
      for (const prefix of ["", "ws_capture_row_", "ws_capture_restore_"]) {
        if (!available.has(prefix + name)) continue;
        for (const actor of actors)
          sql.exec(
            "DELETE FROM " +
              prefix +
              name +
              " WHERE " +
              column +
              "=?" +
              (name === "task_views" ? " AND visibility='private'" : ""),
            actor,
          );
      }
    }
  });
}
