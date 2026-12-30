import { and, eq, isNull } from "drizzle-orm";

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
    .where(and(eq(workspaceMemberships.accountId, account), isNull(workspaces.deletedAt)))
    .orderBy(workspaces.name)
    .all();
}
