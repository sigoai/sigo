import { readAccountProfiles } from "@sigo/accounts/server";
import type { SqliteStore } from "@sigo/sqlite-store";
import {
  WorkspaceStoreError,
  type WorkspaceRosterSnapshot,
  type WorkspaceStoreKernel,
} from "@sigo/workspaces/server";
import { z } from "zod";

import { openDatabase } from "./database.ts";

/** The push can supply display names. Only verified grants supply roles and membership. */
export async function applyVerifiedRoster(
  kernel: WorkspaceStoreKernel,
  db: D1Database,
  current: WorkspaceRosterSnapshot,
  push?: WorkspaceRosterSnapshot,
) {
  if (push && push.rosterVersion !== current.rosterVersion) return false;
  const names = push
    ? new Map(push.members.map((m) => [m.accountId, m.name]))
    : new Map(
        (
          await readAccountProfiles(
            openDatabase(db),
            current.members.map((m) => m.accountId),
          )
        ).map((p) => [p.id, p.name]),
      );
  return kernel.applyRosterSnapshot(
    {
      ...current,
      members: current.members.map(({ accountId, role }) => ({
        accountId,
        role,
        name: names.get(accountId),
      })),
    },
    { init: kernel.getRosterVersion() === 0 },
  );
}

const memberSchema = z.object({ account_id: z.string(), role: z.string() });

/** An equal version alone cannot attest a restored roster. */
export function assertVerifiedRoster(
  kernel: WorkspaceStoreKernel,
  store: SqliteStore,
  current: WorkspaceRosterSnapshot,
  expectedRosterVersion = 0,
) {
  const roles = new Map(current.members.map((m) => [m.accountId, m.role]));
  const local = store
    .all("SELECT account_id,role FROM ws_roster")
    .map((row) => memberSchema.parse(row));
  if (
    kernel.getWorkspaceId() !== current.workspaceId ||
    kernel.getWorkspaceKey() !== current.workspaceKey ||
    current.rosterVersion !== kernel.getRosterVersion() ||
    current.rosterVersion < expectedRosterVersion ||
    kernel.isDeleted() !== (current.deletedAt !== null) ||
    local.length !== roles.size ||
    local.some((m) => roles.get(m.account_id) !== m.role)
  )
    throw new WorkspaceStoreError("NOT_FOUND", "Workspace roster differs from current grants.");
}
