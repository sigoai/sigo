import { and, eq, exists, isNull, ne, sql, type SQL } from "drizzle-orm";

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

export function addressTaken(db: WorkspacesDatabase, address: string, id?: string): SQL<boolean> {
  return sql<boolean>`${exists(
    db
      .select({ id: workspaceAddresses.workspaceId })
      .from(workspaceAddresses)
      .where(
        and(
          eq(workspaceAddresses.address, address),
          id ? ne(workspaceAddresses.workspaceId, id) : undefined,
        ),
      ),
  )}`;
}

/** Find the first free suffix, including gaps. A former address is free only for its original Workspace. */
export async function checkAddress(
  db: WorkspacesDatabase,
  address: string,
  id?: string,
): Promise<{ available: boolean; suggestion: string }> {
  const foreign = id ? sql`and workspace_id <> ${id}` : sql``;
  const row = await db.get<{ value: string }>(sql`WITH RECURSIVE candidates(n, value) AS (
    SELECT 1, ${address}
    UNION ALL
    SELECT n + 1, rtrim(substr(${address}, 1, 62 - length(n + 1)), '-') || '-' || (n + 1)
    FROM candidates
    WHERE EXISTS (SELECT 1 FROM workspace_addresses WHERE address=value ${foreign})
  )
  SELECT value FROM candidates
  WHERE NOT EXISTS (SELECT 1 FROM workspace_addresses WHERE address=value ${foreign})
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
