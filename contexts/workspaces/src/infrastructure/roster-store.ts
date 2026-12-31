import { asc, eq } from "drizzle-orm";

import type { WorkspaceRosterSnapshot } from "../application/workspace-store-port.ts";
import { workspaceRoleSchema } from "../contract.ts";
import type { MemberProfiles } from "./member-store.ts";
import { workspaceMemberships, workspaces } from "./schema.ts";
import type { WorkspacesDatabase } from "./workspace-queries.ts";

// Reads the authoritative Workspace roster snapshot from D1 for pushing into `WorkspaceStore` (ADR-0059)
// and for `WorkspaceStore` self-healing when its local `roster_version` lags D1.

export async function readWorkspaceRosterSnapshot(
  db: WorkspacesDatabase,
  workspaceId: string,
  memberProfiles?: MemberProfiles,
): Promise<WorkspaceRosterSnapshot | null> {
  if (db.verifiedRoster) return db.verifiedRoster(workspaceId);
  const [workspaceRow] = await db
    .select({
      id: workspaces.id,
      key: workspaces.key,
      rosterVersion: workspaces.rosterVersion,
      deletedAt: workspaces.deletedAt,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));

  if (!workspaceRow) return null;

  const memberRows = await db
    .select({
      accountId: workspaceMemberships.accountId,
      role: workspaceMemberships.role,
      paused: workspaceMemberships.paused,
    })
    .from(workspaceMemberships)
    .where(eq(workspaceMemberships.workspaceId, workspaceId))
    .orderBy(asc(workspaceMemberships.joinedAt), asc(workspaceMemberships.accountId));

  const namesById = new Map<string, string>();
  if (memberProfiles && memberRows.length > 0) {
    const profiles = await memberProfiles(memberRows.map((row) => row.accountId));
    for (const profile of profiles) {
      if (profile.name) namesById.set(profile.id, profile.name);
    }
  }

  const roster = memberRows.map((row) => ({
    accountId: row.accountId,
    role: workspaceRoleSchema.parse(row.role),
    name: namesById.get(row.accountId),
  }));
  return {
    workspaceId: workspaceRow.id,
    workspaceKey: workspaceRow.key,
    rosterVersion: workspaceRow.rosterVersion,
    deletedAt: workspaceRow.deletedAt,
    members: roster.filter((_, index) => !memberRows[index]?.paused),
    paused: roster.filter((_, index) => memberRows[index]?.paused),
  };
}
