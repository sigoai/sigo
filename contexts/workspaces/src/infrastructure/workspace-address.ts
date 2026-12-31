import { and, eq, exists, isNull, sql } from "drizzle-orm";

import { larkAvailable } from "./lark-admission.ts";
import { workspaceAddresses, workspaceLarkApps } from "./lark-schema.ts";
import { workspaces } from "./schema.ts";
import { liveOwnedWorkspaceExists } from "./transfer-shared.ts";
import type { WorkspacesDatabase } from "./workspace-queries.ts";

export async function workspaceAddress(db: WorkspacesDatabase, id: string): Promise<string | null> {
  const [row] = await db
    .select({ address: workspaces.address })
    .from(workspaces)
    .where(eq(workspaces.id, id));
  return row?.address ?? null;
}

export async function claimWorkspaceAddress(
  db: WorkspacesDatabase,
  id: string,
  owner: string,
  address: string,
): Promise<boolean> {
  const owned = liveOwnedWorkspaceExists(db, id, owner);
  const claim = db
    .insert(workspaceAddresses)
    .select(
      db
        .select({
          address: sql<string>`${address}`.as("address"),
          workspaceId: workspaces.id,
        })
        .from(workspaces)
        .where(and(eq(workspaces.id, id), owned)),
    )
    .onConflictDoNothing();
  const claimed = db
    .select({ id: workspaceAddresses.workspaceId })
    .from(workspaceAddresses)
    .where(and(eq(workspaceAddresses.address, address), eq(workspaceAddresses.workspaceId, id)));
  // Both statements share a D1 transaction. Losing a race cannot change the current address.
  const [, saved] = await db.batch([
    claim,
    db
      .update(workspaces)
      .set({ address })
      .where(and(eq(workspaces.id, id), owned, exists(claimed)))
      .returning({ id: workspaces.id }),
  ]);
  return saved.length === 1;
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
