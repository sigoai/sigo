import { and, asc, count, eq, isNull, ne, sql, type SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { SPACE_RESTORE_WINDOW_MS, spaceRoleSchema, spaceSchema, type Space } from "../contract.ts";
import { roleCanInvite, roleRefusal, type SpaceRoleRefusal } from "../domain/space-roles.ts";
import { spaceKeyAliases, spaceMemberships, spaces } from "./schema.ts";

// Shared D1 reads and SQL fragments for the Space store modules: the Space view, key and limit predicates, and the
// refusal rules every versioned write starts with.

export type SpacesDatabase = DrizzleD1Database<Record<string, unknown>>;

/** Who writes and when; every Space write takes one. */
export interface WriteContext {
  readonly accountId: string;
  readonly now: number;
  /**
   * SQL predicate that is false while the Account is being deleted. Writes embed it in their guard so no Space is
   * created or changed after Account deletion started.
   */
  readonly accountNotDeleting: SQL<boolean>;
}

/** Why a Space write did not apply; the router maps each reason to one typed Space error. */
export type SpaceRefusal =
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
  | { readonly ok: false; readonly reason: "version_conflict"; readonly latest: Space };

/** Members of the Space in the current row, the Owner included. */
export const memberCount: SQL<number> = sql<number>`(select count(*) from ${spaceMemberships} where ${spaceMemberships.spaceId} = ${spaces.id})`;

/** Space columns as the requesting Account sees them (role from its membership, member count across all members). */
function spaceView(db: SpacesDatabase, accountId: string) {
  return db
    .select({
      id: spaces.id,
      name: spaces.name,
      key: spaces.key,
      color: spaces.color,
      version: spaces.version,
      role: spaceMemberships.role,
      memberCount,
      membersCanInvite: spaces.membersCanInvite,
      createdAt: spaces.createdAt,
      updatedAt: spaces.updatedAt,
    })
    .from(spaces)
    .innerJoin(
      spaceMemberships,
      and(eq(spaceMemberships.spaceId, spaces.id), eq(spaceMemberships.accountId, accountId)),
    );
}

/** The Space wire shape of one `spaceView` row; `canInvite` follows from the role and `Members can invite`. */
function toSpace(row: { role: string; membersCanInvite: boolean }): Space {
  const role = spaceRoleSchema.parse(row.role);
  return spaceSchema.parse({
    ...row,
    role,
    canInvite: roleCanInvite(role, row.membersCanInvite),
  });
}

/** Live Spaces the Account is a member of, oldest first. */
export async function listSpaces(db: SpacesDatabase, accountId: string): Promise<Space[]> {
  const rows = await spaceView(db, accountId)
    .where(isNull(spaces.deletedAt))
    .orderBy(asc(spaces.createdAt), asc(spaces.id));
  return rows.map(toSpace);
}

/** A live Space the Account is a member of, or undefined for non-members, deleted Spaces, and unknown ids alike. */
export async function findSpace(
  db: SpacesDatabase,
  accountId: string,
  spaceId: string,
): Promise<Space | undefined> {
  const [row] = await spaceView(db, accountId).where(
    and(eq(spaces.id, spaceId), isNull(spaces.deletedAt)),
  );
  return row ? toSpace(row) : undefined;
}

/**
 * True when `key` is a current key (live or deleted Space) or a former key of any Space `ownerAccountId` owns.
 * `exceptSpaceId` ignores that Space's own current and former keys, so a Space can take back a key it used before.
 */
export function ownerKeyTaken(
  db: SpacesDatabase,
  ownerAccountId: string,
  key: string,
  exceptSpaceId?: string,
): SQL<boolean> {
  const current = db
    .select({ id: spaces.id })
    .from(spaces)
    .where(
      and(
        eq(spaces.ownerAccountId, ownerAccountId),
        eq(spaces.key, key),
        exceptSpaceId === undefined ? undefined : ne(spaces.id, exceptSpaceId),
      ),
    );
  const former = db
    .select({ id: spaceKeyAliases.spaceId })
    .from(spaceKeyAliases)
    .where(
      and(
        eq(spaceKeyAliases.ownerAccountId, ownerAccountId),
        eq(spaceKeyAliases.key, key),
        exceptSpaceId === undefined ? undefined : ne(spaceKeyAliases.spaceId, exceptSpaceId),
      ),
    );
  return sql<boolean>`(exists ${current} or exists ${former})`;
}

/** Scalar subquery: live (not deleted) Spaces `ownerAccountId` owns. */
export function liveOwnedCount(db: SpacesDatabase, ownerAccountId: string): SQL<number> {
  const live = db
    .select({ value: count() })
    .from(spaces)
    .where(and(eq(spaces.ownerAccountId, ownerAccountId), isNull(spaces.deletedAt)));
  return sql<number>`(${live})`;
}

/** Why a versioned write (update or delete) of a Space the Account can see did not apply, judged from its current row. */
export function refusal(
  current: Space | undefined,
  input: { readonly version: number },
):
  | { readonly ok: false; readonly reason: "not_found" | SpaceRoleRefusal }
  | { readonly ok: false; readonly reason: "version_conflict"; readonly latest: Space }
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
  return now - SPACE_RESTORE_WINDOW_MS;
}
