import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import {
  alwaysAllowSpaceEntitlement,
  type SpaceEntitlement,
} from "../application/space-entitlement.ts";
import {
  deletedSpaceSchema,
  MAX_SPACES_PER_OWNER,
  spaceRestoreUntil,
  spaceRoleSchema,
  type DeletedSpace,
  type DeleteSpaceInput,
  type Space,
} from "../contract.ts";
import { roleRefusal } from "../domain/space-roles.ts";
import { checkCanOwnSpace } from "./member-admission.ts";
import type { MemberProfiles } from "./member-store.ts";
import {
  accountNotifications,
  spaceAccessRequests,
  spaceInvitations,
  spaceInviteLinks,
  spaceKeyAliases,
  spaceMemberEvents,
  spaceMemberships,
  spaceOwnershipTransfers,
  spaces,
} from "./schema.ts";
import {
  findSpace,
  liveOwnedCount,
  memberCount,
  refusal,
  restorableSince,
  type SpacesDatabase,
  type WriteContext,
} from "./space-queries.ts";

// D1 writes for the end of a Space's life: soft delete, Recently deleted, restore inside the restore window, and the
// purge (cron and Account deletion) that removes a Space with its memberships and former keys for good.

/** Deleted Spaces `ownerAccountId` owns that also match `where`, as the Owner sees them in Recently deleted. */
function deletedView(db: SpacesDatabase, ownerAccountId: string, where: SQL | undefined) {
  return db
    .select({
      id: spaces.id,
      name: spaces.name,
      key: spaces.key,
      color: spaces.color,
      memberCount,
      deletedAt: spaces.deletedAt,
    })
    .from(spaces)
    .where(and(eq(spaces.ownerAccountId, ownerAccountId), isNotNull(spaces.deletedAt), where));
}

interface DeletedRow {
  readonly id: string;
  readonly name: string;
  readonly key: string;
  readonly color: string;
  readonly memberCount: number;
  readonly deletedAt: number | null;
}

function toDeletedSpace(row: DeletedRow): DeletedSpace {
  const { deletedAt } = row;
  // `deletedView` only selects rows whose `deleted_at` is set, so null means the query is broken.
  if (deletedAt === null) throw new Error("A deleted Space row has no deleted_at");
  return deletedSpaceSchema.parse({ ...row, restoreUntil: spaceRestoreUntil(deletedAt) });
}

/** Spaces the Account owns and deleted that can still be restored at `now`, most recently deleted first. */
export async function listDeletedSpaces(
  db: SpacesDatabase,
  accountId: string,
  now: number,
): Promise<DeletedSpace[]> {
  const rows = await deletedView(db, accountId, gt(spaces.deletedAt, restorableSince(now))).orderBy(
    desc(spaces.deletedAt),
    desc(spaces.id),
  );
  return rows.map(toDeletedSpace);
}

export type DeleteSpaceResult =
  | { readonly ok: true; readonly space: DeletedSpace }
  | {
      readonly ok: false;
      readonly reason: "not_found" | "owner_only" | "guest_read_only" | "account_deleting";
    }
  | { readonly ok: false; readonly reason: "version_conflict"; readonly latest: Space };

/**
 * Soft-deletes a Space when the Account is its Owner and `version` still matches: sets `deleted_at` and bumps the
 * version. The key and former keys stay reserved, and memberships are kept so a restore is lossless.
 */
export async function deleteSpace(
  db: SpacesDatabase,
  { accountId, now, accountNotDeleting }: WriteContext,
  remove: DeleteSpaceInput,
): Promise<DeleteSpaceResult> {
  const before = refusal(await findSpace(db, accountId, remove.id), remove);
  if (before) return before;
  const [written] = await db
    .update(spaces)
    .set({ deletedAt: now, version: sql`${spaces.version} + 1`, updatedAt: now })
    .where(
      and(
        eq(spaces.id, remove.id),
        eq(spaces.ownerAccountId, accountId),
        isNull(spaces.deletedAt),
        eq(spaces.version, remove.version),
        accountNotDeleting,
      ),
    )
    .returning({ id: spaces.id });
  if (written) {
    const [row] = await deletedView(db, accountId, eq(spaces.id, remove.id));
    if (row) return { ok: true, space: toDeletedSpace(row) };
  }
  const raced = refusal(await findSpace(db, accountId, remove.id), remove);
  return raced ?? { ok: false, reason: "account_deleting" };
}

export type RestoreSpaceResult =
  | { readonly ok: true; readonly space: Space }
  | {
      readonly ok: false;
      readonly reason:
        | "not_found"
        | "owner_only"
        | "guest_read_only"
        | "restore_expired"
        | "limit_reached"
        | "account_deleting";
    };

/** Why restoring a deleted Space did not apply, judged from its row and the requester's membership. */
async function restoreRefusal(
  db: SpacesDatabase,
  accountId: string,
  spaceId: string,
  now: number,
): Promise<RestoreSpaceResult | undefined> {
  const [row] = await db
    .select({ role: spaceMemberships.role, deletedAt: spaces.deletedAt })
    .from(spaces)
    .innerJoin(
      spaceMemberships,
      and(eq(spaceMemberships.spaceId, spaces.id), eq(spaceMemberships.accountId, accountId)),
    )
    .where(and(eq(spaces.id, spaceId), isNotNull(spaces.deletedAt)));
  if (!row || row.deletedAt === null) return { ok: false, reason: "not_found" };
  const denied = roleRefusal(spaceRoleSchema.parse(row.role), "owner");
  if (denied) return { ok: false, reason: denied };
  if (row.deletedAt <= restorableSince(now)) return { ok: false, reason: "restore_expired" };
  return undefined;
}

/**
 * Restores a deleted Space inside the restore window: clears `deleted_at` and bumps the version, leaving name, key,
 * color, and memberships as they were. The live-Space limit applies as it does to create.
 */
export async function restoreSpace(
  db: SpacesDatabase,
  { accountId, now, accountNotDeleting }: WriteContext,
  spaceId: string,
  entitlement: SpaceEntitlement = alwaysAllowSpaceEntitlement,
): Promise<RestoreSpaceResult> {
  const before = await restoreRefusal(db, accountId, spaceId, now);
  if (before) return before;
  if (!(await checkCanOwnSpace(db, entitlement, accountId))) {
    const [eligibility] = await db
      .select({ allowed: sql<number>`${accountNotDeleting}` })
      .from(sql`(select 1)`);
    return eligibility?.allowed
      ? { ok: false, reason: "limit_reached" }
      : { ok: false, reason: "account_deleting" };
  }
  const live = liveOwnedCount(db, accountId);
  const [written] = await db
    .update(spaces)
    .set({ deletedAt: null, version: sql`${spaces.version} + 1`, updatedAt: now })
    .where(
      and(
        eq(spaces.id, spaceId),
        eq(spaces.ownerAccountId, accountId),
        gt(spaces.deletedAt, restorableSince(now)),
        sql`${live} < ${MAX_SPACES_PER_OWNER}`,
        accountNotDeleting,
      ),
    )
    .returning({ id: spaces.id });
  const after = written ? await findSpace(db, accountId, spaceId) : undefined;
  if (after) return { ok: true, space: after };
  const raced = await restoreRefusal(db, accountId, spaceId, now);
  if (raced) return raced;
  const [state] = await db.select({ value: live }).from(sql`(select 1)`);
  return (state?.value ?? 0) >= MAX_SPACES_PER_OWNER
    ? { ok: false, reason: "limit_reached" }
    : { ok: false, reason: "account_deleting" };
}

/**
 * Removes every row of the Spaces `doomed` selects. Nothing cascades, so memberships, key aliases, and membership events
 * go first, all in one batch so a Space never survives without its Owner membership or loses its rows halfway.
 */
async function purgeSpaces(
  db: SpacesDatabase,
  doomed: SQL,
  extra?: SQL,
  extraAccessRequests?: SQL,
  transferExtra?: SQL,
) {
  const ids = db.select({ id: spaces.id }).from(spaces).where(doomed);
  await db.batch([
    db.delete(spaceMemberships).where(or(inArray(spaceMemberships.spaceId, ids), extra)),
    db.delete(spaceInvitations).where(inArray(spaceInvitations.spaceId, ids)),
    db.delete(spaceInviteLinks).where(inArray(spaceInviteLinks.spaceId, ids)),
    db
      .delete(spaceAccessRequests)
      .where(or(inArray(spaceAccessRequests.spaceId, ids), extraAccessRequests)),
    db
      .delete(spaceOwnershipTransfers)
      .where(or(inArray(spaceOwnershipTransfers.spaceId, ids), transferExtra)),
    db.delete(spaceKeyAliases).where(inArray(spaceKeyAliases.spaceId, ids)),
    db.delete(spaceMemberEvents).where(inArray(spaceMemberEvents.spaceId, ids)),
    db.delete(spaces).where(doomed),
  ]);
}

/**
 * Cron sweep: permanently deletes Spaces whose restore window ended at `now`, with their memberships and former keys,
 * which releases those keys for the Owner. Idempotent.
 */
export async function purgeExpiredSpaces(db: SpacesDatabase, now: number): Promise<void> {
  // A live Space has a NULL `deleted_at`, which never compares true.
  await purgeSpaces(db, lte(spaces.deletedAt, restorableSince(now)));
}

export interface AccountDeletionPendingTransfer {
  readonly id: string;
  readonly toAccountId: string;
  readonly toName: string;
  readonly createdAt: number;
}

export interface AccountDeletionBlockingSpace {
  readonly id: string;
  readonly name: string;
  readonly key: string;
  readonly color: string;
  readonly version: number;
  readonly memberCount: number;
  readonly pendingTransfer: AccountDeletionPendingTransfer | null;
}

/**
 * Live Spaces owned by `accountId` that have at least one other active member (Member or Guest), oldest first.
 * Each must be transferred (with recipient acceptance) or soft-deleted before deleting the Owner's Account (ADR-0052).
 */
export async function listAccountDeletionBlockingSpaces(
  db: SpacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
): Promise<AccountDeletionBlockingSpace[]> {
  const rows = await db
    .select({
      id: spaces.id,
      name: spaces.name,
      key: spaces.key,
      color: spaces.color,
      version: spaces.version,
      memberCount,
    })
    .from(spaces)
    .where(and(eq(spaces.ownerAccountId, accountId), isNull(spaces.deletedAt), gt(memberCount, 1)))
    .orderBy(asc(spaces.createdAt), asc(spaces.id));

  if (rows.length === 0) return [];

  const pendingRows = await db
    .select({
      id: spaceOwnershipTransfers.id,
      spaceId: spaceOwnershipTransfers.spaceId,
      toAccountId: spaceOwnershipTransfers.toAccountId,
      createdAt: spaceOwnershipTransfers.createdAt,
    })
    .from(spaceOwnershipTransfers)
    .where(
      and(
        inArray(
          spaceOwnershipTransfers.spaceId,
          rows.map((row) => row.id),
        ),
        eq(spaceOwnershipTransfers.fromAccountId, accountId),
        eq(spaceOwnershipTransfers.status, "pending"),
      ),
    );

  const recipientNames = new Map<string, string>();
  if (pendingRows.length > 0) {
    const list = await profiles([...new Set(pendingRows.map((row) => row.toAccountId))]);
    for (const profile of list) recipientNames.set(profile.id, profile.name);
  }
  const transferBySpace = new Map(pendingRows.map((row) => [row.spaceId, row]));

  return rows.map((row) => {
    const pending = transferBySpace.get(row.id);
    return {
      id: row.id,
      name: row.name,
      key: row.key,
      color: row.color,
      version: row.version,
      memberCount: row.memberCount,
      pendingTransfer: pending
        ? {
            id: pending.id,
            toAccountId: pending.toAccountId,
            toName: recipientNames.get(pending.toAccountId) ?? "Someone",
            createdAt: pending.createdAt,
          }
        : null,
    };
  });
}

/**
 * Account deletion: permanently deletes every remaining Space the Account owns (solo live Spaces and any already
 * soft-deleted Spaces) with all their memberships and former keys, removes the Account's memberships in other Spaces,
 * revokes pending invitations it issued in other Spaces, and clears its access requests, transfers, and notifications.
 */
export async function purgeAccountSpaces(db: SpacesDatabase, accountId: string): Promise<void> {
  await purgeSpaces(
    db,
    eq(spaces.ownerAccountId, accountId),
    eq(spaceMemberships.accountId, accountId),
    eq(spaceAccessRequests.accountId, accountId),
    or(
      eq(spaceOwnershipTransfers.toAccountId, accountId),
      eq(spaceOwnershipTransfers.fromAccountId, accountId),
    ),
  );
  await db.batch([
    db
      .update(spaceInvitations)
      .set({ status: "revoked", respondedAt: Date.now() })
      .where(
        and(eq(spaceInvitations.invitedBy, accountId), eq(spaceInvitations.status, "pending")),
      ),
    db.delete(accountNotifications).where(eq(accountNotifications.accountId, accountId)),
  ]);
}
