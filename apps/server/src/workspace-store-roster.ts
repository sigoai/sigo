import { readAccountProfiles } from "@sigo/accounts/server";
import type { SqliteStore } from "@sigo/sqlite-store";
import {
  WorkspaceStoreError,
  type WorkspaceRosterSnapshot,
  type WorkspaceStoreKernel,
} from "@sigo/workspaces/server";
import { z } from "zod";

import { openDatabase } from "./database.ts";
import { workspaceIdOf, type GrantNamespace } from "./workspace-admission.ts";

export async function readVerifiedRoster(
  ctx: DurableObjectState,
  grants: GrantNamespace,
  id: string,
) {
  if (workspaceIdOf(ctx.id.name ?? "") !== id) throw new Error("Wrong Workspace identity");
  const proof = await grants.getByName(id).roster(id);
  if (!proof) throw new WorkspaceStoreError("NOT_FOUND", "Workspace grants unavailable.");
  return proof;
}

/** The push can supply display names. Only verified grants supply roles and membership. */
export async function applyVerifiedRoster(
  kernel: WorkspaceStoreKernel,
  db: D1Database,
  current: WorkspaceRosterSnapshot,
  push?: WorkspaceRosterSnapshot,
) {
  if (push && push.rosterVersion !== current.rosterVersion) return false;
  const members = [...current.members, ...(current.paused ?? [])];
  const names = push
    ? new Map([...push.members, ...(push.paused ?? [])].map((m) => [m.accountId, m.name]))
    : new Map(
        (
          await readAccountProfiles(
            openDatabase(db),
            members.map((m) => m.accountId),
          )
        ).map((p) => [p.id, p.name]),
      );
  return kernel.applyRosterSnapshot(
    {
      ...current,
      paused: current.paused?.map((m) => ({ ...m, name: names.get(m.accountId) })) ?? [],
      members: current.members.map(({ accountId, role }) => ({
        accountId,
        role,
        name: names.get(accountId),
      })),
    },
    { init: kernel.getRosterVersion() === 0 },
  );
}

const memberSchema = z.object({ account_id: z.string(), role: z.string(), paused: z.number() });

/** An equal version alone cannot attest a restored roster. */
export function assertVerifiedRoster(
  kernel: WorkspaceStoreKernel,
  store: SqliteStore,
  current: WorkspaceRosterSnapshot,
  expectedRosterVersion = 0,
) {
  const roles = new Map<string, string>(current.members.map((m) => [m.accountId, m.role]));
  for (const m of current.paused ?? []) roles.set(m.accountId, "paused");
  const local = store
    .all("SELECT account_id,role,paused FROM ws_roster")
    .map((row) => memberSchema.parse(row));
  if (
    kernel.getWorkspaceId() !== current.workspaceId ||
    kernel.getWorkspaceKey() !== current.workspaceKey ||
    current.rosterVersion !== kernel.getRosterVersion() ||
    current.rosterVersion < expectedRosterVersion ||
    kernel.isDeleted() !== (current.deletedAt !== null) ||
    local.length !== roles.size ||
    local.some(
      (m) =>
        roles.get(m.account_id) !== (m.paused === 1 && m.role === "member" ? "paused" : m.role) ||
        (m.paused !== 0 && m.paused !== 1),
    )
  )
    throw new WorkspaceStoreError("NOT_FOUND", "Workspace roster differs from current grants.");
}

// No old roster or initialization hooks on an imported candidate. A retry after a
// lost RPC reply must still validate the mirror and finish the assignment sweep.
export async function installCandidateRoster(
  kernel: WorkspaceStoreKernel,
  store: SqliteStore,
  db: D1Database,
  snapshot: WorkspaceRosterSnapshot,
) {
  if (kernel.getRosterVersion() === 0) {
    if (store.all("SELECT 1 FROM ws_roster LIMIT 1").length)
      throw new Error("Historical candidate roster");
    const members = [...snapshot.members, ...(snapshot.paused ?? [])];
    const profiles = await readAccountProfiles(
      openDatabase(db),
      members.map((m) => m.accountId),
    );
    const names = new Map(profiles.map((p) => [p.id, p.name]));
    if (names.size !== members.length) throw new Error("Missing candidate accounts");
    await kernel.applyRosterSnapshot(
      {
        ...snapshot,
        paused: snapshot.paused?.map((m) => ({ ...m, name: names.get(m.accountId) })) ?? [],
        members: snapshot.members.map((m) => ({ ...m, name: names.get(m.accountId) })),
      },
      { init: false },
    );
  }
  assertVerifiedRoster(kernel, store, snapshot);
  store.transaction((tx) => {
    tx.run(`UPDATE tasks SET assignee=NULL WHERE assignee IS NOT NULL AND
 (json_extract(assignee,'$.kind') IS NOT 'member' OR NOT EXISTS
 (SELECT 1 FROM ws_roster WHERE account_id=json_extract(tasks.assignee,'$.accountId') AND role IN ('owner','member')))`);
    tx.run(
      "UPDATE projects SET lead_account_id=NULL WHERE lead_account_id NOT IN (SELECT account_id FROM ws_roster WHERE role IN ('owner','member'))",
    );
    tx.run(
      "DELETE FROM comment_followers WHERE account_id NOT IN (SELECT account_id FROM ws_roster)",
    );
    tx.run(
      "DELETE FROM comment_update_items WHERE account_id NOT IN (SELECT account_id FROM ws_roster)",
    );
  });
}

export async function assertRecoveryCandidate(
  ctx: DurableObjectState,
  operationId: string,
  digest: string,
  id: string,
) {
  const marker = await ctx.storage.get<{ operationId: string; digest: string }>(
    "verified-candidate",
  );
  if (
    marker?.operationId !== operationId ||
    marker.digest !== digest ||
    !ctx.id.name?.startsWith(id + "~")
  )
    throw new Error("Unverified candidate");
}
