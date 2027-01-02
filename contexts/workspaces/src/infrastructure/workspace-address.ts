import { and, eq, isNull, sql, type SQL } from "drizzle-orm";

import { larkAvailable } from "./lark-admission.ts";
import { workspaceAddresses, workspaceLarkApps } from "./lark-schema.ts";
import { workspaces } from "./schema.ts";
import type { WorkspacesDatabase } from "./workspace-queries.ts";

export async function workspaceAddress(db: WorkspacesDatabase, id: string): Promise<string | null> {
  const [row] = await db
    .select({ address: workspaces.address })
    .from(workspaces)
    .where(eq(workspaces.id, id));
  return row?.address ?? null;
}

// The permanent claims own former addresses. A current Workspace row also prevents reuse
// while a damaged claim is awaiting repair.
export function addressTaken(address: string | SQL, id?: string): SQL<boolean> {
  const otherClaim = id ? sql`and workspace_id <> ${id}` : sql``;
  const otherWorkspace = id ? sql`and id <> ${id}` : sql``;
  return sql<boolean>`(
    exists (select 1 from workspace_addresses where address = ${address} ${otherClaim})
    or exists (select 1 from workspaces where address = ${address} ${otherWorkspace})
  )`;
}

/** Find the first free suffix, including gaps. A former address is free only for its original Workspace. */
export async function checkAddress(
  db: WorkspacesDatabase,
  address: string,
  id?: string,
): Promise<{ available: boolean; suggestion: string }> {
  const taken = addressTaken(sql`value`, id);
  const row = await db.get<{ value: string }>(sql`WITH RECURSIVE candidates(n, value) AS (
    SELECT 1, ${address}
    UNION ALL
    SELECT n + 1, rtrim(substr(${address}, 1, 62 - length(n + 1)), '-') || '-' || (n + 1)
    FROM candidates
    WHERE ${taken}
  )
  SELECT value FROM candidates
  WHERE NOT ${taken}
  LIMIT 1`);
  if (!row) throw new Error("Missing Workspace address suggestion");
  return { available: address === row.value, suggestion: row.value };
}

export async function liveAddressTarget(
  db: WorkspacesDatabase,
  address: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ id: workspaces.id })
    .from(workspaceAddresses)
    .innerJoin(workspaces, eq(workspaces.id, workspaceAddresses.workspaceId))
    .where(and(eq(workspaceAddresses.address, address), isNull(workspaces.deletedAt)));
  return row?.id;
}

export async function larkAddressTarget(
  db: WorkspacesDatabase,
  address: string,
): Promise<{ target: string; connection: string; name: string } | undefined> {
  const [row] = await db
    .select({
      target: workspaces.id,
      connection: workspaceLarkApps.connectionId,
      name: workspaces.name,
    })
    .from(workspaceAddresses)
    .innerJoin(workspaces, eq(workspaces.id, workspaceAddresses.workspaceId))
    .innerJoin(workspaceLarkApps, eq(workspaceLarkApps.workspaceId, workspaces.id))
    .where(
      and(eq(workspaceAddresses.address, address), isNull(workspaces.deletedAt), larkAvailable()),
    );
  return row;
}
