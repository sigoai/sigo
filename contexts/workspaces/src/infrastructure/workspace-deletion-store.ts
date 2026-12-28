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
  alwaysAllowWorkspaceEntitlement,
  type WorkspaceEntitlement,
} from "../application/workspace-entitlement.ts";
import type { WorkspaceStorePort } from "../application/workspace-store-port.ts";
import {
  deletedWorkspaceSchema,
  MAX_WORKSPACES_PER_OWNER,
  workspaceRestoreUntil,
  workspaceRoleSchema,
  type DeletedWorkspace,
  type DeleteWorkspaceInput,
  type Workspace,
} from "../contract.ts";
import { roleRefusal } from "../domain/workspace-roles.ts";
import { checkCanOwnWorkspace } from "./member-admission.ts";
import type { MemberProfiles } from "./member-store.ts";
import { readWorkspaceRosterSnapshot } from "./roster-store.ts";
import {
  accountNotifications,
  workspaceAccessRequests,
  workspaceInvitations,
  workspaceInviteLinks,
  workspaceKeyAliases,
  workspaceMemberEvents,
  workspaceMemberships,
  workspaceMentionSummaries,
  workspaceOwnershipTransfers,
  workspaces,
} from "./schema.ts";
import {
  findWorkspace,
  liveOwnedCount,
  memberCount,
  refusal,
  restorableSince,
  type WorkspacesDatabase,
  type WriteContext,
} from "./workspace-queries.ts";

// D1 writes for the end of a Workspace's life: soft delete, Recently deleted, restore inside the restore window, and the
// purge (cron and Account deletion) that removes a Workspace with its memberships and former keys for good.

/** Deleted Workspaces `ownerAccountId` owns that also match `where`, as the Owner sees them in Recently deleted. */
function deletedView(db: WorkspacesDatabase, ownerAccountId: string, where: SQL | undefined) {
  return db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      key: workspaces.key,
      color: workspaces.color,
      memberCount,
      deletedAt: workspaces.deletedAt,
    })
    .from(workspaces)
    .where(
      and(eq(workspaces.ownerAccountId, ownerAccountId), isNotNull(workspaces.deletedAt), where),
    );
}

interface DeletedRow {
  readonly id: string;
  readonly name: string;
  readonly key: string;
  readonly color: string;
  readonly memberCount: number;
  readonly deletedAt: number | null;
}

function toDeletedWorkspace(row: DeletedRow): DeletedWorkspace {
  const { deletedAt } = row;
  // `deletedView` only selects rows whose `deleted_at` is set, so null means the query is broken.
  if (deletedAt === null) throw new Error("A deleted Workspace row has no deleted_at");
  return deletedWorkspaceSchema.parse({ ...row, restoreUntil: workspaceRestoreUntil(deletedAt) });
}

/** Workspaces the Account owns and deleted that can still be restored at `now`, most recently deleted first. */
export async function listDeletedWorkspaces(
  db: WorkspacesDatabase,
  accountId: string,
  now: number,
): Promise<DeletedWorkspace[]> {
  const rows = await deletedView(
    db,
    accountId,
    gt(workspaces.deletedAt, restorableSince(now)),
  ).orderBy(desc(workspaces.deletedAt), desc(workspaces.id));
  return rows.map(toDeletedWorkspace);
}

export type DeleteWorkspaceResult =
  | { readonly ok: true; readonly workspace: DeletedWorkspace }
  | {
      readonly ok: false;
      readonly reason: "not_found" | "owner_only" | "guest_read_only" | "account_deleting";
    }
  | { readonly ok: false; readonly reason: "version_conflict"; readonly latest: Workspace };

/**
 * Soft-deletes a Workspace when the Account is its Owner and `version` still matches: sets `deleted_at` and bumps the
 * version. The key and former keys stay reserved, and memberships are kept so a restore is lossless.
 */
export async function deleteWorkspace(
  db: WorkspacesDatabase,
  { accountId, now, accountNotDeleting }: WriteContext,
  remove: DeleteWorkspaceInput,
): Promise<DeleteWorkspaceResult> {
  const before = refusal(await findWorkspace(db, accountId, remove.id), remove);
  if (before) return before;
  const markDeleted = db
    .update(workspaces)
    .set({
      deletedAt: now,
      version: sql`${workspaces.version} + 1`,
      rosterVersion: sql`${workspaces.rosterVersion} + 1`,
      updatedAt: now,
    })
    .where(
      and(
        eq(workspaces.id, remove.id),
        eq(workspaces.ownerAccountId, accountId),
        isNull(workspaces.deletedAt),
        eq(workspaces.version, remove.version),
        accountNotDeleting,
      ),
    )
    .returning({ id: workspaces.id });
  // What it says about people goes at once. Its store publishes it again when it is restored.
  const forgetMentions = db.delete(workspaceMentionSummaries).where(
    inArray(
      workspaceMentionSummaries.workspaceId,
      db
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(and(eq(workspaces.id, remove.id), isNotNull(workspaces.deletedAt))),
    ),
  );
  const [[written]] = await db.batch([markDeleted, forgetMentions]);
  if (written) {
    const [row] = await deletedView(db, accountId, eq(workspaces.id, remove.id));
    if (row) return { ok: true, workspace: toDeletedWorkspace(row) };
  }
  const raced = refusal(await findWorkspace(db, accountId, remove.id), remove);
  return raced ?? { ok: false, reason: "account_deleting" };
}

export type RestoreWorkspaceResult =
  | { readonly ok: true; readonly workspace: Workspace }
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

/** Why restoring a deleted Workspace did not apply, judged from its row and the requester's membership. */
async function restoreRefusal(
  db: WorkspacesDatabase,
  accountId: string,
  workspaceId: string,
  now: number,
): Promise<RestoreWorkspaceResult | undefined> {
  const [row] = await db
    .select({ role: workspaceMemberships.role, deletedAt: workspaces.deletedAt })
    .from(workspaces)
    .innerJoin(
      workspaceMemberships,
      and(
        eq(workspaceMemberships.workspaceId, workspaces.id),
        eq(workspaceMemberships.accountId, accountId),
      ),
    )
    .where(and(eq(workspaces.id, workspaceId), isNotNull(workspaces.deletedAt)));
  if (!row || row.deletedAt === null) return { ok: false, reason: "not_found" };
  const denied = roleRefusal(workspaceRoleSchema.parse(row.role), "owner");
  if (denied) return { ok: false, reason: denied };
  if (row.deletedAt <= restorableSince(now)) return { ok: false, reason: "restore_expired" };
  return undefined;
}

/**
 * Restores a deleted Workspace inside the restore window: clears `deleted_at` and bumps the version, leaving name, key,
 * color, and memberships as they were. The live-Workspace limit applies as it does to create.
 */
export async function restoreWorkspace(
  db: WorkspacesDatabase,
  { accountId, now, accountNotDeleting }: WriteContext,
  workspaceId: string,
  entitlement: WorkspaceEntitlement = alwaysAllowWorkspaceEntitlement,
): Promise<RestoreWorkspaceResult> {
  const before = await restoreRefusal(db, accountId, workspaceId, now);
  if (before) return before;
  if (!(await checkCanOwnWorkspace(db, entitlement, accountId))) {
    const [eligibility] = await db
      .select({ allowed: sql<number>`${accountNotDeleting}` })
      .from(sql`(select 1)`);
    return eligibility?.allowed
      ? { ok: false, reason: "limit_reached" }
      : { ok: false, reason: "account_deleting" };
  }
  const live = liveOwnedCount(db, accountId);
  const [written] = await db
    .update(workspaces)
    .set({
      deletedAt: null,
      version: sql`${workspaces.version} + 1`,
      rosterVersion: sql`${workspaces.rosterVersion} + 1`,
      updatedAt: now,
    })
    .where(
      and(
        eq(workspaces.id, workspaceId),
        eq(workspaces.ownerAccountId, accountId),
        gt(workspaces.deletedAt, restorableSince(now)),
        sql`${live} < ${MAX_WORKSPACES_PER_OWNER}`,
        accountNotDeleting,
      ),
    )
    .returning({ id: workspaces.id });
  const after = written ? await findWorkspace(db, accountId, workspaceId) : undefined;
  if (after) return { ok: true, workspace: after };
  const raced = await restoreRefusal(db, accountId, workspaceId, now);
  if (raced) return raced;
  const [state] = await db.select({ value: live }).from(sql`(select 1)`);
  return (state?.value ?? 0) >= MAX_WORKSPACES_PER_OWNER
    ? { ok: false, reason: "limit_reached" }
    : { ok: false, reason: "account_deleting" };
}

/**
 * Removes every row of the Workspaces `doomed` selects. Nothing cascades, so memberships, key aliases, and membership events
 * go first, all in one batch so a Workspace never survives without its Owner membership or loses its rows halfway.
 */
async function purgeWorkspaces(
  db: WorkspacesDatabase,
  doomed: SQL,
  extra?: SQL,
  extraAccessRequests?: SQL,
  transferExtra?: SQL,
  mentionExtra?: SQL,
) {
  const ids = db.select({ id: workspaces.id }).from(workspaces).where(doomed);
  await db.batch([
    db
      .delete(workspaceMemberships)
      .where(or(inArray(workspaceMemberships.workspaceId, ids), extra)),
    db.delete(workspaceInvitations).where(inArray(workspaceInvitations.workspaceId, ids)),
    db.delete(workspaceInviteLinks).where(inArray(workspaceInviteLinks.workspaceId, ids)),
    db
      .delete(workspaceAccessRequests)
      .where(or(inArray(workspaceAccessRequests.workspaceId, ids), extraAccessRequests)),
    db
      .delete(workspaceOwnershipTransfers)
      .where(or(inArray(workspaceOwnershipTransfers.workspaceId, ids), transferExtra)),
    db
      .delete(workspaceMentionSummaries)
      .where(or(inArray(workspaceMentionSummaries.workspaceId, ids), mentionExtra)),
    db.delete(workspaceKeyAliases).where(inArray(workspaceKeyAliases.workspaceId, ids)),
    db.delete(workspaceMemberEvents).where(inArray(workspaceMemberEvents.workspaceId, ids)),
    db.delete(workspaces).where(doomed),
  ]);
}

/**
 * Cron sweep: permanently deletes Workspaces whose restore window ended at `now`, with their memberships and former keys,
 * which releases those keys for the Owner. Idempotent.
 */
export async function purgeExpiredWorkspaces(
  db: WorkspacesDatabase,
  now: number,
  workspaceStore?: WorkspaceStorePort,
): Promise<void> {
  // A live Workspace has a NULL `deleted_at`, which never compares true.
  const doomed = lte(workspaces.deletedAt, restorableSince(now));
  const doomedRows = workspaceStore
    ? await db.select({ id: workspaces.id }).from(workspaces).where(doomed)
    : [];
  await purgeWorkspaces(db, doomed);
  if (workspaceStore && doomedRows.length > 0) {
    await Promise.all(doomedRows.map((row) => workspaceStore.notifyWorkspacePurged(row.id)));
  }
}

export interface AccountDeletionPendingTransfer {
  readonly id: string;
  readonly toAccountId: string;
  readonly toName: string;
  readonly createdAt: number;
}

export interface AccountDeletionBlockingWorkspace {
  readonly id: string;
  readonly name: string;
  readonly key: string;
  readonly color: string;
  readonly version: number;
  readonly memberCount: number;
  readonly pendingTransfer: AccountDeletionPendingTransfer | null;
}

/**
 * Live Workspaces owned by `accountId` that have at least one other active member (Member or Guest), oldest first.
 * Each must be transferred (with recipient acceptance) or soft-deleted before deleting the Owner's Account (ADR-0052).
 */
export async function listAccountDeletionBlockingWorkspaces(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
): Promise<AccountDeletionBlockingWorkspace[]> {
  const rows = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      key: workspaces.key,
      color: workspaces.color,
      version: workspaces.version,
      memberCount,
    })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.ownerAccountId, accountId),
        isNull(workspaces.deletedAt),
        gt(memberCount, 1),
      ),
    )
    .orderBy(asc(workspaces.createdAt), asc(workspaces.id));

  if (rows.length === 0) return [];

  const pendingRows = await db
    .select({
      id: workspaceOwnershipTransfers.id,
      workspaceId: workspaceOwnershipTransfers.workspaceId,
      toAccountId: workspaceOwnershipTransfers.toAccountId,
      createdAt: workspaceOwnershipTransfers.createdAt,
    })
    .from(workspaceOwnershipTransfers)
    .where(
      and(
        inArray(
          workspaceOwnershipTransfers.workspaceId,
          rows.map((row) => row.id),
        ),
        eq(workspaceOwnershipTransfers.fromAccountId, accountId),
        eq(workspaceOwnershipTransfers.status, "pending"),
      ),
    );

  const recipientNames = new Map<string, string>();
  if (pendingRows.length > 0) {
    const list = await profiles([...new Set(pendingRows.map((row) => row.toAccountId))]);
    for (const profile of list) recipientNames.set(profile.id, profile.name);
  }
  const transferByWorkspace = new Map(pendingRows.map((row) => [row.workspaceId, row]));

  return rows.map((row) => {
    const pending = transferByWorkspace.get(row.id);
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
 * Account deletion: permanently deletes every remaining Workspace the Account owns (solo live Workspaces and any already
 * soft-deleted Workspaces) with all their memberships and former keys, removes the Account's memberships in other Workspaces,
 * revokes pending invitations it issued in other Workspaces, and clears its access requests, transfers, and notifications.
 */
export async function purgeAccountWorkspaces(
  db: WorkspacesDatabase,
  accountId: string,
  workspaceStore?: WorkspaceStorePort,
): Promise<void> {
  const ownedRows = workspaceStore
    ? await db
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.ownerAccountId, accountId))
    : [];
  const joinedRows = await db
    .select({ workspaceId: workspaceMemberships.workspaceId })
    .from(workspaceMemberships)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMemberships.workspaceId))
    .where(
      and(
        eq(workspaceMemberships.accountId, accountId),
        sql`${workspaces.ownerAccountId} <> ${accountId}`,
      ),
    );
  const joinedIds = joinedRows.map((row) => row.workspaceId);

  await purgeWorkspaces(
    db,
    eq(workspaces.ownerAccountId, accountId),
    eq(workspaceMemberships.accountId, accountId),
    eq(workspaceAccessRequests.accountId, accountId),
    or(
      eq(workspaceOwnershipTransfers.toAccountId, accountId),
      eq(workspaceOwnershipTransfers.fromAccountId, accountId),
    ),
    eq(workspaceMentionSummaries.accountId, accountId),
  );
  const cleanupStatements = [
    ...(joinedIds.length > 0
      ? [
          db
            .update(workspaces)
            .set({ rosterVersion: sql`${workspaces.rosterVersion} + 1` })
            .where(inArray(workspaces.id, joinedIds)),
        ]
      : []),
    db
      .update(workspaceInvitations)
      .set({ status: "revoked", respondedAt: Date.now() })
      .where(
        and(
          eq(workspaceInvitations.invitedBy, accountId),
          eq(workspaceInvitations.status, "pending"),
        ),
      ),
    db.delete(accountNotifications).where(eq(accountNotifications.accountId, accountId)),
  ] as const;
  await db.batch([cleanupStatements[0], ...cleanupStatements.slice(1)]);

  if (workspaceStore) {
    await Promise.all([
      ...ownedRows.map((row) => workspaceStore.notifyWorkspacePurged(row.id)),
      ...joinedIds.map(async (workspaceId) => {
        const snapshot = await readWorkspaceRosterSnapshot(db, workspaceId);
        if (snapshot) await workspaceStore.pushRoster(snapshot);
      }),
    ]);
  }
}
