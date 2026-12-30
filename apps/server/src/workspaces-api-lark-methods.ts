import { larkAvailable } from "@sigo/workspaces/server";
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";

import type { Database } from "./database.ts";
import { larkApps, workspaceLarkApps, workspaceMemberships, workspaces } from "./schema.ts";

export function larkSignInTargets(db: Database, account: string) {
  return db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      region: larkApps.region,
      appId: larkApps.appId,
      connection: larkApps.id,
    })
    .from(workspaceMemberships)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMemberships.workspaceId))
    .innerJoin(workspaceLarkApps, eq(workspaceLarkApps.workspaceId, workspaces.id))
    .innerJoin(larkApps, eq(larkApps.id, workspaceLarkApps.connectionId))
    .where(
      and(
        eq(workspaceMemberships.accountId, account),
        isNull(workspaces.deletedAt),
        larkAvailable(),
      ),
    )
    .orderBy(workspaces.name)
    .all();
}

// Only a live Workspace can supply the credentials for an identity. A pending
// removal can still be used today, but cannot guarantee access after its deadline.
export function liveLarkBinding(): SQL {
  return sql`exists (select 1 from workspace_lark_apps b join workspaces w on w.id=b.workspace_id
    where b.connection_id=lark_apps.id and w.deleted_at is null and b.remove_at is null)`;
}

export function larkRisk(connection: string | SQL, providers: string[], account?: string): SQL {
  return sql`select distinct i.account_id from lark_identities i
    join lark_apps a on a.region=i.region and a.app_id=i.app_id and a.tenant_key=i.tenant_key
    join accounts person on person.id=i.account_id and person.deleting=0
    where a.id=${connection} and (${account ?? null} is null or i.account_id=${account ?? null})
    and not exists (
      select 1 from account_identities social where social.account_id=i.account_id
      and social.provider_id in (select value from json_each(${JSON.stringify(providers)}))
    )
    and not exists (
      select 1 from lark_identities other
      join lark_apps on lark_apps.region=other.region and lark_apps.app_id=other.app_id
        and lark_apps.tenant_key=other.tenant_key
      where other.account_id=i.account_id and lark_apps.id<>${connection} and ${liveLarkBinding()}
    )`;
}

export async function endingLarkMethods(db: Database, account: string, providers: string[]) {
  const rows = await db
    .select({ name: workspaces.name, removeAt: workspaceLarkApps.removeAt })
    .from(workspaceLarkApps)
    .innerJoin(workspaces, eq(workspaces.id, workspaceLarkApps.workspaceId))
    .where(
      and(
        isNull(workspaces.deletedAt),
        sql`${workspaceLarkApps.removeAt} is not null`,
        larkAvailable(),
        sql`exists (${larkRisk(sql`${workspaceLarkApps.connectionId}`, providers, account)})`,
      ),
    );
  return rows.flatMap(({ name, removeAt }) => (removeAt === null ? [] : [{ name, removeAt }]));
}
