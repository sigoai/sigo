import { and, asc, count, desc, eq, isNull, ne, sql, type SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import {
  WORKSPACE_RESTORE_WINDOW_MS,
  workspaceRoleSchema,
  workspaceSchema,
  type Workspace,
} from "../contract.ts";
import {
  roleCanInvite,
  roleRefusal,
  type WorkspaceRoleRefusal,
} from "../domain/workspace-roles.ts";
import { workspaceAddresses } from "./lark-schema.ts";
import { workspaceKeyAliases, workspaceMemberships, workspaces } from "./schema.ts";

// Shared D1 reads and SQL fragments for the Workspace store modules: the Workspace view, key and limit predicates, and the
// refusal rules every versioned write starts with.

export type WorkspacesDatabase = DrizzleD1Database<Record<string, unknown>> & {
  larkProof?: (workspaceId: string, accountId: string) => SQL<boolean>;
  verifiedRoster?: (
    id: string,
  ) => Promise<import("../application/workspace-store-port.ts").WorkspaceRosterSnapshot | null>;
};

async function currentMemberships<T extends { id: string }>(
  db: WorkspacesDatabase,
  accountId: string,
  rows: T[],
) {
  const { verifiedRoster } = db;
  if (!verifiedRoster) return rows;
  const rosters = await Promise.all(rows.map((row) => verifiedRoster(row.id)));
  return rows.filter(
    (_, i) =>
      rosters[i]?.deletedAt === null && rosters[i]?.members.some((m) => m.accountId === accountId),
  );
}

/** Who writes and when; every Workspace write takes one. */
export interface WriteContext {
  readonly accountId: string;
  readonly now: number;
  /**
   * SQL predicate that is false while the Account is being deleted. Writes embed it in their guard so no Workspace is
   * created or changed after Account deletion started.
   */
  readonly accountNotDeleting: SQL<boolean>;
}

/** Why a Workspace write did not apply; the router maps each reason to one typed Workspace error. */
export type WorkspaceRefusal =
  | {
      readonly ok: false;
      readonly reason:
        | "not_found"
        | "owner_only"
        | "guest_read_only"
        | "key_taken"
        | "limit_reached"
        | "join_limit_reached"
        | "restore_expired"
        | "account_deleting"
        | "owner_cannot_leave"
        | "owner_role_immutable"
        | "invalid_reassign_target";
    }
  | { readonly ok: false; readonly reason: "address_taken"; readonly suggestion: string }
  | { readonly ok: false; readonly reason: "version_conflict"; readonly latest: Workspace };

/** Members of the Workspace in the current row, the Owner included. */
export const memberCount: SQL<number> = sql<number>`(select count(*) from ${workspaceMemberships} where ${workspaceMemberships.workspaceId} = ${workspaces.id})`;

/** Workspace columns as the requesting Account sees them (role from its membership, member count across all members). */
function workspaceView(db: WorkspacesDatabase, accountId: string) {
  return db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      address: workspaces.address,
      formerAddresses: sql<string>`(select json_group_array(address) from ${workspaceAddresses}
        where workspace_id = ${workspaces.id} and address <> ${workspaces.address})`.mapWith(
        JSON.parse,
      ),
      key: workspaces.key,
      color: workspaces.color,
      version: workspaces.version,
      role: workspaceMemberships.role,
      memberCount,
      membersCanInvite: workspaces.membersCanInvite,
      createdAt: workspaces.createdAt,
      updatedAt: workspaces.updatedAt,
    })
    .from(workspaces)
    .innerJoin(
      workspaceMemberships,
      and(
        eq(workspaceMemberships.workspaceId, workspaces.id),
        eq(workspaceMemberships.accountId, accountId),
        eq(workspaceMemberships.paused, 0),
      ),
    );
}

/** The Workspace wire shape of one `workspaceView` row; `canInvite` follows from the role and `Members can invite`. */
function toWorkspace(row: { role: string; membersCanInvite: boolean }): Workspace {
  const role = workspaceRoleSchema.parse(row.role);
  return workspaceSchema.parse({
    ...row,
    role,
    canInvite: roleCanInvite(role, row.membersCanInvite),
  });
}

/** Live Workspaces the Account is a member of, oldest first. */
export async function listWorkspaces(
  db: WorkspacesDatabase,
  accountId: string,
): Promise<Workspace[]> {
  const rows = await workspaceView(db, accountId)
    .where(isNull(workspaces.deletedAt))
    .orderBy(asc(workspaces.createdAt), asc(workspaces.id));
  return (await currentMemberships(db, accountId, rows)).map(toWorkspace);
}

/** A live Workspace the Account is an active member of, with what a cross-Workspace read needs to reach its store. */
export interface MemberWorkspaceRoster {
  readonly id: string;
  readonly name: string;
  readonly rosterVersion: number;
  readonly joinedAt: number;
}

/** Live Workspaces the Account is an active member of (ids, roster versions, join times); unordered. */
export async function listMemberWorkspaceRosters(
  db: WorkspacesDatabase,
  accountId: string,
): Promise<MemberWorkspaceRoster[]> {
  const rows = await db
    .select({
      id: workspaces.id,
      rosterVersion: workspaces.rosterVersion,
      name: workspaces.name,
      joinedAt: workspaceMemberships.joinedAt,
    })
    .from(workspaceMemberships)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMemberships.workspaceId))
    .where(and(eq(workspaceMemberships.accountId, accountId), isNull(workspaces.deletedAt)));
  return currentMemberships(db, accountId, rows);
}

/** A live Workspace the Account is a member of, or undefined for non-members, deleted Workspaces, and unknown ids alike. */
export async function findWorkspace(
  db: WorkspacesDatabase,
  accountId: string,
  workspaceId: string,
): Promise<Workspace | undefined> {
  const [row] = await workspaceView(db, accountId).where(
    and(eq(workspaces.id, workspaceId), isNull(workspaces.deletedAt)),
  );
  return row && (await currentMemberships(db, accountId, [row])).length
    ? toWorkspace(row)
    : undefined;
}

/**
 * True when `key` is a current key (live or deleted Workspace) or a former key of any Workspace `ownerAccountId` owns.
 * `exceptWorkspaceId` ignores that Workspace's own current and former keys, so a Workspace can take back a key it used before.
 */
export function ownerKeyTaken(
  db: WorkspacesDatabase,
  ownerAccountId: string,
  key: string,
  exceptWorkspaceId?: string,
): SQL<boolean> {
  const current = db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.ownerAccountId, ownerAccountId),
        eq(workspaces.key, key),
        exceptWorkspaceId === undefined ? undefined : ne(workspaces.id, exceptWorkspaceId),
      ),
    );
  const former = db
    .select({ id: workspaceKeyAliases.workspaceId })
    .from(workspaceKeyAliases)
    .where(
      and(
        eq(workspaceKeyAliases.ownerAccountId, ownerAccountId),
        eq(workspaceKeyAliases.key, key),
        exceptWorkspaceId === undefined
          ? undefined
          : ne(workspaceKeyAliases.workspaceId, exceptWorkspaceId),
      ),
    );
  return sql<boolean>`(exists ${current} or exists ${former})`;
}

/** Scalar subquery: live (not deleted) Workspaces `ownerAccountId` owns. */
export function liveOwnedCount(db: WorkspacesDatabase, ownerAccountId: string): SQL<number> {
  const live = db
    .select({ value: count() })
    .from(workspaces)
    .where(and(eq(workspaces.ownerAccountId, ownerAccountId), isNull(workspaces.deletedAt)));
  return sql<number>`(${live})`;
}

/** Why a versioned write (update or delete) of a Workspace the Account can see did not apply, judged from its current row. */
export function refusal(
  current: Workspace | undefined,
  input: { readonly version: number },
):
  | { readonly ok: false; readonly reason: "not_found" | WorkspaceRoleRefusal }
  | { readonly ok: false; readonly reason: "version_conflict"; readonly latest: Workspace }
  | undefined {
  if (!current) return { ok: false, reason: "not_found" };
  const denied = roleRefusal(current.role, "owner");
  if (denied) return { ok: false, reason: denied };
  if (current.version !== input.version)
    return { ok: false, reason: "version_conflict", latest: current };
  return undefined;
}

/** Oldest `deleted_at` that is still inside the restore window at `now`. */
export function restorableSince(now: number): number {
  return now - WORKSPACE_RESTORE_WINDOW_MS;
}

export interface WorkspaceKeyMatch {
  readonly id: string;
  readonly key: string;
  readonly rosterVersion: number;
  readonly matchedVia: "current" | "alias";
}

/**
 * Finds live Workspaces that `accountId` is an active member of and whose current key OR a retired alias in
 * `workspace_key_aliases` matches `key` (ADR-0045, ADR-0059). Non-members and deleted Workspaces never appear.
 * Ordered: `preferredWorkspaceId` first, then current key matches, then most recently retired alias matches.
 */
export async function findWorkspacesByKeyOrAlias(
  db: WorkspacesDatabase,
  accountId: string,
  key: string,
  preferredWorkspaceId?: string,
): Promise<WorkspaceKeyMatch[]> {
  const normalizedKey = key.trim().toUpperCase();
  const [currentRows, aliasRows] = await Promise.all([
    db
      .select({
        id: workspaces.id,
        key: workspaces.key,
        rosterVersion: workspaces.rosterVersion,
        createdAt: workspaces.createdAt,
      })
      .from(workspaces)
      .innerJoin(
        workspaceMemberships,
        and(
          eq(workspaceMemberships.workspaceId, workspaces.id),
          eq(workspaceMemberships.accountId, accountId),
          eq(workspaceMemberships.paused, 0),
        ),
      )
      .where(and(eq(workspaces.key, normalizedKey), isNull(workspaces.deletedAt)))
      .orderBy(asc(workspaces.createdAt), asc(workspaces.id)),
    db
      .select({
        id: workspaces.id,
        key: workspaces.key,
        rosterVersion: workspaces.rosterVersion,
        retiredAt: workspaceKeyAliases.retiredAt,
      })
      .from(workspaceKeyAliases)
      .innerJoin(workspaces, eq(workspaces.id, workspaceKeyAliases.workspaceId))
      .innerJoin(
        workspaceMemberships,
        and(
          eq(workspaceMemberships.workspaceId, workspaces.id),
          eq(workspaceMemberships.accountId, accountId),
          eq(workspaceMemberships.paused, 0),
        ),
      )
      .where(and(eq(workspaceKeyAliases.key, normalizedKey), isNull(workspaces.deletedAt)))
      .orderBy(desc(workspaceKeyAliases.retiredAt), asc(workspaces.id)),
  ]);

  const seen = new Set<string>();
  const matches: WorkspaceKeyMatch[] = [];

  for (const row of currentRows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    matches.push({
      id: row.id,
      key: row.key,
      rosterVersion: row.rosterVersion,
      matchedVia: "current",
    });
  }
  for (const row of aliasRows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    matches.push({
      id: row.id,
      key: row.key,
      rosterVersion: row.rosterVersion,
      matchedVia: "alias",
    });
  }

  if (preferredWorkspaceId !== undefined) {
    const preferredIndex = matches.findIndex((match) => match.id === preferredWorkspaceId);
    if (preferredIndex > 0) {
      const [preferred] = matches.splice(preferredIndex, 1);
      if (preferred) matches.unshift(preferred);
    }
  }

  return currentMemberships(db, accountId, matches);
}
