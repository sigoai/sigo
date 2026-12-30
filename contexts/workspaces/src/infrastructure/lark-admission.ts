import { sql, type SQL } from "drizzle-orm";

import { workspaceLarkApps as bindings } from "./lark-schema.ts";
import { workspaceMemberEvents as events } from "./schema.ts";
import type { WorkspacesDatabase } from "./workspace-queries.ts";

export const LARK_GRACE_MS: number = 7 * 86_400_000;

// Evaluate the cutoff in D1, including writes queued before the deadline.
export function larkAvailable(): SQL<boolean> {
  return sql`(${bindings.removeAt} is null or ${bindings.removeAt} > unixepoch('subsec') * 1000)`;
}

export function automaticJoin(id: string, accountId: string): SQL<boolean> {
  return sql`exists (select 1 from ${bindings} where ${bindings.workspaceId} = ${id}
    and ${bindings.enabledAt} is not null and ${bindings.autoJoin} = 1 and ${larkAvailable()})
    and not exists (select 1 from ${events} where ${events.workspaceId} = ${id}
    and ${events.subjectAccountId} = ${accountId} and ${events.kind} = 'removed'
    and not exists (select 1 from ${events} as admitted
      where admitted.workspace_id = ${id} and admitted.subject_account_id = ${accountId}
      and admitted.kind = 'joined' and admitted.via in ('invitation', 'request', 'link')
      and admitted.created_at > ${events.createdAt}))`;
}

// The Service contributes the Accounts proof. Check it inside the same D1
// transaction as the claim, so a removed identity cannot consume an invitation.
export function admissionProof(
  db: WorkspacesDatabase,
  id: string,
  accountId: string,
): {
  allowed: SQL<boolean>;
  verifiedAt: (now: number) => SQL;
  promotion: (now: number) => { verifiedAt: SQL; verificationDeadline: SQL };
} {
  const enabled = sql<boolean>`exists (select 1 from ${bindings} where ${bindings.workspaceId} = ${id}
    and ${bindings.enabledAt} is not null)`;
  const verified = db.larkProof?.(id, accountId) ?? sql<boolean>`false`;
  return {
    allowed: sql<boolean>`(not ${enabled} or ${verified})`,
    verifiedAt: (now: number) => sql`case when ${enabled} then ${now} end`,
    promotion: (now: number) => ({
      verifiedAt: sql`case when ${enabled} and ${verified} then ${now} end`,
      verificationDeadline: sql`case when ${enabled} and not ${verified} then ${now + LARK_GRACE_MS} end`,
    }),
  };
}
