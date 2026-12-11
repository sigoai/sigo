import { and, eq, isNull, ne, sql, type SQL } from "drizzle-orm";

import type { SpaceEntitlement } from "../application/space-entitlement.ts";
import {
  MAX_SPACES_PER_OWNER,
  spaceColorSchema,
  spaceOwnershipTransferSchema,
  spaceRoleSchema,
  type Space,
  type SpaceOwnershipTransfer,
  type SpaceRole,
} from "../contract.ts";
import { serializeTransferDecisionPayload } from "../domain/account-notification-payload.ts";
import { roleRefusal } from "../domain/space-roles.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import { checkCanOwnSpace } from "./member-admission.ts";
import { viewerRole, type MemberProfiles } from "./member-store.ts";
import {
  accountNotifications,
  spaceKeyAliases,
  spaceMemberEvents,
  spaceMemberships,
  spaceOwnershipTransfers,
  spaces,
} from "./schema.ts";
import {
  findSpace,
  liveOwnedCount,
  ownerKeyTaken,
  type SpacesDatabase,
  type WriteContext,
} from "./space-queries.ts";

// Atomic D1 reads and writes for Space ownership transfers (ADR-0046, ADR-0052, SIGO-591).
// At most one pending transfer may exist per Space (partial unique index). Accepting runs in one `db.batch([...])`
// that claims the pending row, writes the `transferred` event and `transfer_accepted` notification, demotes the old
// Owner to Member, promotes the recipient to Owner, updates `spaces.owner_account_id` without bumping `version`, and
// transfers non-conflicting key aliases.

export interface SpaceTransferPushInput {
  readonly recipientAccountId: string;
  readonly spaceId: string;
  readonly spaceName: string;
  readonly fromName: string;
  readonly transferId: string;
}

export type SendSpaceTransferPush = (input: SpaceTransferPushInput) => Promise<void>;

export interface TransferStoreDeps {
  readonly memberProfiles: MemberProfiles;
  readonly entitlement: SpaceEntitlement;
}

export type TransferStoreRefusal = {
  readonly ok: false;
  readonly reason:
    | "not_found"
    | "owner_only"
    | "guest_read_only"
    | "invalid_transfer_target"
    | "transfer_already_pending"
    | "transfer_not_pending"
    | "limit_reached"
    | "key_taken"
    | "account_deleting";
};

export type GetSpaceTransferResult =
  | { readonly ok: true; readonly transfer: SpaceOwnershipTransfer | null }
  | TransferStoreRefusal;

export type CreateSpaceTransferResult =
  | { readonly ok: true; readonly transfer: SpaceOwnershipTransfer }
  | TransferStoreRefusal;

export type CancelSpaceTransferResult =
  | { readonly ok: true; readonly canceled: boolean }
  | TransferStoreRefusal;

export type AcceptSpaceTransferResult =
  | { readonly ok: true; readonly space: Space }
  | TransferStoreRefusal;

export type DeclineSpaceTransferResult = { readonly ok: true } | TransferStoreRefusal;

async function memberRole(
  db: SpacesDatabase,
  spaceId: string,
  accountId: string,
): Promise<SpaceRole | undefined> {
  const [row] = await db
    .select({ role: spaceMemberships.role })
    .from(spaceMemberships)
    .where(and(eq(spaceMemberships.spaceId, spaceId), eq(spaceMemberships.accountId, accountId)));
  return row ? spaceRoleSchema.parse(row.role) : undefined;
}

async function formatTransfer(
  profiles: MemberProfiles,
  row: {
    readonly id: string;
    readonly spaceId: string;
    readonly fromAccountId: string;
    readonly toAccountId: string;
    readonly createdAt: number;
  },
): Promise<SpaceOwnershipTransfer> {
  const list = await profiles([row.fromAccountId, row.toAccountId]);
  const names = new Map(list.map((profile) => [profile.id, profile.name]));
  return spaceOwnershipTransferSchema.parse({
    id: row.id,
    spaceId: row.spaceId,
    fromAccountId: row.fromAccountId,
    fromName: names.get(row.fromAccountId) ?? "Someone",
    toAccountId: row.toAccountId,
    toName: names.get(row.toAccountId) ?? "Someone",
    createdAt: row.createdAt,
  });
}

function liveOwnedSpaceExists(
  db: SpacesDatabase,
  spaceId: string,
  ownerAccountId: string,
): SQL<boolean> {
  const query = db
    .select({ id: spaces.id })
    .from(spaces)
    .where(
      and(
        eq(spaces.id, spaceId),
        eq(spaces.ownerAccountId, ownerAccountId),
        isNull(spaces.deletedAt),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

function activeRoleExists(
  db: SpacesDatabase,
  spaceId: string,
  accountId: string,
  role: SpaceRole,
): SQL<boolean> {
  const query = db
    .select({ accountId: spaceMemberships.accountId })
    .from(spaceMemberships)
    .where(
      and(
        eq(spaceMemberships.spaceId, spaceId),
        eq(spaceMemberships.accountId, accountId),
        eq(spaceMemberships.role, role),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

function pendingTransferExists(db: SpacesDatabase, spaceId: string): SQL<boolean> {
  const query = db
    .select({ id: spaceOwnershipTransfers.id })
    .from(spaceOwnershipTransfers)
    .where(
      and(
        eq(spaceOwnershipTransfers.spaceId, spaceId),
        eq(spaceOwnershipTransfers.status, "pending"),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

/** Reads the Space's active pending ownership transfer (Owner only), or null when none is pending. */
export async function getPendingSpaceTransfer(
  db: SpacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
  spaceId: string,
): Promise<GetSpaceTransferResult> {
  const viewer = await viewerRole(db, accountId, spaceId);
  if (!viewer) return { ok: false, reason: "not_found" };
  const denied = roleRefusal(viewer, "owner");
  if (denied) return { ok: false, reason: denied };

  const [row] = await db
    .select({
      id: spaceOwnershipTransfers.id,
      spaceId: spaceOwnershipTransfers.spaceId,
      fromAccountId: spaceOwnershipTransfers.fromAccountId,
      toAccountId: spaceOwnershipTransfers.toAccountId,
      createdAt: spaceOwnershipTransfers.createdAt,
    })
    .from(spaceOwnershipTransfers)
    .where(
      and(
        eq(spaceOwnershipTransfers.spaceId, spaceId),
        eq(spaceOwnershipTransfers.fromAccountId, accountId),
        eq(spaceOwnershipTransfers.status, "pending"),
      ),
    );
  if (!row) return { ok: true, transfer: null };
  return { ok: true, transfer: await formatTransfer(profiles, row) };
}

/**
 * Initiates an ownership transfer to `toAccountId` (Owner only). Only active `member` accounts are eligible (never
 * Guests, the Owner, or non-members), and at most one pending transfer may exist per Space.
 */
export async function createSpaceTransfer(
  db: SpacesDatabase,
  profiles: MemberProfiles,
  write: WriteContext,
  input: { readonly id: string; readonly toAccountId: string },
  notifyTransferPush?: SendSpaceTransferPush,
): Promise<CreateSpaceTransferResult> {
  const { accountId: ownerAccountId, now, accountNotDeleting } = write;
  const { id: spaceId, toAccountId } = input;

  const diagnose = async (): Promise<TransferStoreRefusal | undefined> => {
    const viewer = await viewerRole(db, ownerAccountId, spaceId);
    if (!viewer) return { ok: false, reason: "not_found" };
    const denied = roleRefusal(viewer, "owner");
    if (denied) return { ok: false, reason: denied };
    if (toAccountId === ownerAccountId) return { ok: false, reason: "invalid_transfer_target" };
    const targetRole = await memberRole(db, spaceId, toAccountId);
    if (targetRole !== "member") return { ok: false, reason: "invalid_transfer_target" };
    const [existing] = await db
      .select({ id: spaceOwnershipTransfers.id })
      .from(spaceOwnershipTransfers)
      .where(
        and(
          eq(spaceOwnershipTransfers.spaceId, spaceId),
          eq(spaceOwnershipTransfers.status, "pending"),
        ),
      );
    if (existing) return { ok: false, reason: "transfer_already_pending" };
    return undefined;
  };

  const before = await diagnose();
  if (before) return before;

  const transferId = uuidv7(now);
  const spaceLive = liveOwnedSpaceExists(db, spaceId, ownerAccountId);
  const targetIsMember = activeRoleExists(db, spaceId, toAccountId, "member");
  const hasPending = pendingTransferExists(db, spaceId);

  const insertTransfer = db
    .insert(spaceOwnershipTransfers)
    .select(
      db
        .select({
          id: sql`${transferId}`.as("id"),
          spaceId: sql`${spaceId}`.as("space_id"),
          fromAccountId: sql`${ownerAccountId}`.as("from_account_id"),
          toAccountId: sql`${toAccountId}`.as("to_account_id"),
          status: sql`'pending'`.as("status"),
          createdAt: sql`${now}`.as("created_at"),
          respondedAt: sql`null`.as("responded_at"),
        })
        .from(sql`(select 1)`)
        .where(and(spaceLive, targetIsMember, sql`not ${hasPending}`, accountNotDeleting)),
    )
    .returning({
      id: spaceOwnershipTransfers.id,
      spaceId: spaceOwnershipTransfers.spaceId,
      fromAccountId: spaceOwnershipTransfers.fromAccountId,
      toAccountId: spaceOwnershipTransfers.toAccountId,
      createdAt: spaceOwnershipTransfers.createdAt,
    });

  let inserted;
  try {
    inserted = await insertTransfer;
  } catch (error) {
    // Only a concurrent transfer creation racing past the guard can trip the pending unique index.
    const raced = await diagnose();
    if (raced) return raced;
    throw error;
  }

  const created = inserted[0];
  if (created) {
    const transfer = await formatTransfer(profiles, created);
    if (notifyTransferPush) {
      const [spaceRow] = await db
        .select({ name: spaces.name })
        .from(spaces)
        .where(eq(spaces.id, spaceId));
      if (spaceRow) {
        await notifyTransferPush({
          recipientAccountId: transfer.toAccountId,
          spaceId: transfer.spaceId,
          spaceName: spaceRow.name,
          fromName: transfer.fromName,
          transferId: transfer.id,
        });
      }
    }
    return { ok: true, transfer };
  }

  const raced = await diagnose();
  return raced ?? { ok: false, reason: "account_deleting" };
}

/** Cancels the Space's pending ownership transfer (Owner only). Idempotent when no transfer is pending. */
export async function cancelSpaceTransfer(
  db: SpacesDatabase,
  write: WriteContext,
  spaceId: string,
): Promise<CancelSpaceTransferResult> {
  const { accountId: ownerAccountId, now, accountNotDeleting } = write;

  const viewer = await viewerRole(db, ownerAccountId, spaceId);
  if (!viewer) return { ok: false, reason: "not_found" };
  const denied = roleRefusal(viewer, "owner");
  if (denied) return { ok: false, reason: denied };

  const updated = await db
    .update(spaceOwnershipTransfers)
    .set({ status: "canceled", respondedAt: now })
    .where(
      and(
        eq(spaceOwnershipTransfers.spaceId, spaceId),
        eq(spaceOwnershipTransfers.fromAccountId, ownerAccountId),
        eq(spaceOwnershipTransfers.status, "pending"),
        liveOwnedSpaceExists(db, spaceId, ownerAccountId),
        accountNotDeleting,
      ),
    )
    .returning({ id: spaceOwnershipTransfers.id });

  if (updated.length > 0) return { ok: true, canceled: true };

  const [stillAllowed] = await db
    .select({ allowed: sql<number>`${accountNotDeleting}` })
    .from(sql`(select 1)`);
  if (!stillAllowed?.allowed) return { ok: false, reason: "account_deleting" };

  const afterViewer = await viewerRole(db, ownerAccountId, spaceId);
  if (!afterViewer) return { ok: false, reason: "not_found" };
  const afterDenied = roleRefusal(afterViewer, "owner");
  if (afterDenied) return { ok: false, reason: afterDenied };

  return { ok: true, canceled: false };
}

/** Finds the target transfer row for `accept` or `decline`, verifying the Space is live and the caller is the recipient. */
async function loadRecipientTransfer(
  db: SpacesDatabase,
  spaceId: string,
  toAccountId: string,
  transferId?: string,
) {
  const [spaceRow] = await db
    .select({
      id: spaces.id,
      ownerAccountId: spaces.ownerAccountId,
      name: spaces.name,
      key: spaces.key,
      color: spaces.color,
    })
    .from(spaces)
    .where(and(eq(spaces.id, spaceId), isNull(spaces.deletedAt)));
  if (!spaceRow) return { ok: false as const, reason: "not_found" as const };

  const callerRole = await memberRole(db, spaceId, toAccountId);
  if (!callerRole) return { ok: false as const, reason: "not_found" as const };

  const [transfer] = await db
    .select({
      id: spaceOwnershipTransfers.id,
      fromAccountId: spaceOwnershipTransfers.fromAccountId,
      toAccountId: spaceOwnershipTransfers.toAccountId,
      status: spaceOwnershipTransfers.status,
    })
    .from(spaceOwnershipTransfers)
    .where(
      and(
        eq(spaceOwnershipTransfers.spaceId, spaceId),
        eq(spaceOwnershipTransfers.toAccountId, toAccountId),
        transferId === undefined
          ? eq(spaceOwnershipTransfers.status, "pending")
          : eq(spaceOwnershipTransfers.id, transferId),
      ),
    );
  if (!transfer) return { ok: false as const, reason: "not_found" as const };
  if (transfer.status !== "pending") {
    return { ok: false as const, reason: "transfer_not_pending" as const };
  }
  return { ok: true as const, spaceRow, callerRole, transfer };
}

/**
 * Accepts a pending ownership transfer addressed to `write.accountId`. Verifies `entitlement.canOwnSpace` and key
 * availability, then atomically swaps the Owner/Member roles, updates `spaces.owner_account_id` without bumping
 * `version`, transfers non-conflicting key aliases, logs a `transferred` event, and notifies the previous Owner.
 */
export async function acceptSpaceTransfer(
  db: SpacesDatabase,
  deps: TransferStoreDeps,
  write: WriteContext,
  input: { readonly id: string; readonly transferId?: string | undefined },
): Promise<AcceptSpaceTransferResult> {
  const { accountId: toAccountId, now, accountNotDeleting } = write;
  const { id: spaceId, transferId } = input;

  const loaded = await loadRecipientTransfer(db, spaceId, toAccountId, transferId);
  if (!loaded.ok) return loaded;

  const { spaceRow, callerRole, transfer } = loaded;
  if (callerRole !== "member") return { ok: false, reason: "invalid_transfer_target" };
  if (spaceRow.ownerAccountId !== transfer.fromAccountId) {
    return { ok: false, reason: "transfer_not_pending" };
  }

  if (!(await checkCanOwnSpace(db, deps.entitlement, toAccountId))) {
    return { ok: false, reason: "limit_reached" };
  }

  const [recipientProfile] = await deps.memberProfiles([toAccountId]);
  const recipientName = recipientProfile?.name ?? "Someone";
  const fromAccountId = transfer.fromAccountId;
  const targetTransferId = transfer.id;

  const spaceLive = liveOwnedSpaceExists(db, spaceId, fromAccountId);
  const fromIsOwner = activeRoleExists(db, spaceId, fromAccountId, "owner");
  const toIsMember = activeRoleExists(db, spaceId, toAccountId, "member");
  const keyTaken = ownerKeyTaken(db, toAccountId, spaceRow.key, spaceId);
  const ownedCount = liveOwnedCount(db, toAccountId);

  const claimTransfer = db
    .update(spaceOwnershipTransfers)
    .set({ status: "accepted", respondedAt: now })
    .where(
      and(
        eq(spaceOwnershipTransfers.id, targetTransferId),
        eq(spaceOwnershipTransfers.spaceId, spaceId),
        eq(spaceOwnershipTransfers.fromAccountId, fromAccountId),
        eq(spaceOwnershipTransfers.toAccountId, toAccountId),
        eq(spaceOwnershipTransfers.status, "pending"),
        spaceLive,
        fromIsOwner,
        toIsMember,
        sql`not ${keyTaken}`,
        sql`${ownedCount} < ${MAX_SPACES_PER_OWNER}`,
        accountNotDeleting,
      ),
    )
    .returning({ id: spaceOwnershipTransfers.id });

  const claimed = sql<boolean>`exists (select 1 from ${spaceOwnershipTransfers} where ${spaceOwnershipTransfers.id} = ${targetTransferId} and ${spaceOwnershipTransfers.status} = 'accepted' and ${spaceOwnershipTransfers.respondedAt} = ${now} and ${spaceOwnershipTransfers.toAccountId} = ${toAccountId})`;

  const insertEvent = db.insert(spaceMemberEvents).select(
    db
      .select({
        id: sql`${uuidv7(now)}`.as("id"),
        spaceId: spaceMemberships.spaceId,
        kind: sql`'transferred'`.as("kind"),
        actorAccountId: sql`${fromAccountId}`.as("actor_account_id"),
        subjectAccountId: sql`${toAccountId}`.as("subject_account_id"),
        subjectEmail: sql`null`.as("subject_email"),
        role: sql`'owner'`.as("role"),
        via: sql`'transfer'`.as("via"),
        createdAt: sql`${now}`.as("created_at"),
      })
      .from(spaceMemberships)
      .where(
        and(
          eq(spaceMemberships.spaceId, spaceId),
          eq(spaceMemberships.accountId, fromAccountId),
          eq(spaceMemberships.role, "owner"),
          claimed,
        ),
      ),
  );

  const insertNotification = db.insert(accountNotifications).select(
    db
      .select({
        id: sql`${uuidv7(now)}`.as("id"),
        accountId: sql`${fromAccountId}`.as("account_id"),
        kind: sql`'transfer_accepted'`.as("kind"),
        payload: sql`${serializeTransferDecisionPayload({
          spaceId,
          spaceName: spaceRow.name,
          spaceColor: spaceColorSchema.parse(spaceRow.color),
          actorAccountId: toAccountId,
          actorName: recipientName,
        })}`.as("payload"),
        readAt: sql`null`.as("read_at"),
        createdAt: sql`${now}`.as("created_at"),
      })
      .from(spaceMemberships)
      .where(
        and(
          eq(spaceMemberships.spaceId, spaceId),
          eq(spaceMemberships.accountId, fromAccountId),
          eq(spaceMemberships.role, "owner"),
          claimed,
        ),
      ),
  );

  // Demote the previous Owner before promoting the recipient so the partial unique index on `(space_id) WHERE role = 'owner'` holds at every step.
  const demoteOldOwner = db
    .update(spaceMemberships)
    .set({ role: "member" })
    .where(
      and(
        eq(spaceMemberships.spaceId, spaceId),
        eq(spaceMemberships.accountId, fromAccountId),
        eq(spaceMemberships.role, "owner"),
        claimed,
      ),
    );

  const promoteNewOwner = db
    .update(spaceMemberships)
    .set({ role: "owner" })
    .where(
      and(
        eq(spaceMemberships.spaceId, spaceId),
        eq(spaceMemberships.accountId, toAccountId),
        eq(spaceMemberships.role, "member"),
        claimed,
      ),
    );

  // Ownership transfer is a membership operation and intentionally preserves `spaces.version` (ADR-0052).
  const updateSpaceOwner = db
    .update(spaces)
    .set({ ownerAccountId: toAccountId, updatedAt: now })
    .where(
      and(
        eq(spaces.id, spaceId),
        eq(spaces.ownerAccountId, fromAccountId),
        isNull(spaces.deletedAt),
        claimed,
      ),
    );

  // Drop former-key aliases that collide with keys the new Owner already holds, then move the remaining aliases.
  const aliasCollidesWithNewOwner = sql<boolean>`(
    exists (select 1 from ${spaces} where ${spaces.ownerAccountId} = ${toAccountId} and ${spaces.key} = ${spaceKeyAliases.key} and ${ne(spaces.id, spaceId)})
    or exists (select 1 from ${spaceKeyAliases} as existing_alias where existing_alias.owner_account_id = ${toAccountId} and existing_alias.key = ${spaceKeyAliases.key} and existing_alias.space_id <> ${spaceId})
  )`;

  const deleteConflictingAliases = db
    .delete(spaceKeyAliases)
    .where(
      and(
        eq(spaceKeyAliases.spaceId, spaceId),
        eq(spaceKeyAliases.ownerAccountId, fromAccountId),
        aliasCollidesWithNewOwner,
        claimed,
      ),
    );

  const moveRemainingAliases = db
    .update(spaceKeyAliases)
    .set({ ownerAccountId: toAccountId })
    .where(
      and(
        eq(spaceKeyAliases.spaceId, spaceId),
        eq(spaceKeyAliases.ownerAccountId, fromAccountId),
        claimed,
      ),
    );

  const diagnose = db
    .select({
      live: sql<number>`${spaceLive}`,
      keyTaken: sql<number>`${keyTaken}`,
      owned: sql<number>`${ownedCount}`,
      allowed: sql<number>`${accountNotDeleting}`,
    })
    .from(sql`(select 1)`);

  let claimedRows;
  let diagnosticRows;
  try {
    [claimedRows, , , , , , , , diagnosticRows] = await db.batch([
      claimTransfer,
      insertEvent,
      insertNotification,
      demoteOldOwner,
      promoteNewOwner,
      updateSpaceOwner,
      deleteConflictingAliases,
      moveRemainingAliases,
      diagnose,
    ]);
  } catch (error) {
    // A concurrent Space creation by the new Owner using the same key can trip `spaces_owner_key_idx`.
    const [state] = await diagnose;
    if (state?.keyTaken) return { ok: false, reason: "key_taken" };
    throw error;
  }

  if (claimedRows.length > 0) {
    const space = await findSpace(db, toAccountId, spaceId);
    if (space) return { ok: true, space };
  }

  const [state] = diagnosticRows;
  if (!state?.allowed) return { ok: false, reason: "account_deleting" };
  if (state.keyTaken) return { ok: false, reason: "key_taken" };
  if ((state.owned ?? 0) >= MAX_SPACES_PER_OWNER) return { ok: false, reason: "limit_reached" };
  const raced = await loadRecipientTransfer(db, spaceId, toAccountId, transferId);
  if (!raced.ok) return raced;
  return { ok: false, reason: "transfer_not_pending" };
}

/**
 * Declines a pending ownership transfer addressed to `write.accountId` and notifies the Owner in Inbox `Done`.
 */
export async function declineSpaceTransfer(
  db: SpacesDatabase,
  profiles: MemberProfiles,
  write: WriteContext,
  input: { readonly id: string; readonly transferId?: string | undefined },
): Promise<DeclineSpaceTransferResult> {
  const { accountId: toAccountId, now, accountNotDeleting } = write;
  const { id: spaceId, transferId } = input;

  const loaded = await loadRecipientTransfer(db, spaceId, toAccountId, transferId);
  if (!loaded.ok) return loaded;

  const { spaceRow, transfer } = loaded;
  const [recipientProfile] = await profiles([toAccountId]);
  const recipientName = recipientProfile?.name ?? "Someone";
  const fromAccountId = transfer.fromAccountId;
  const targetTransferId = transfer.id;
  const spaceLive = liveOwnedSpaceExists(db, spaceId, fromAccountId);

  const claimDecline = db
    .update(spaceOwnershipTransfers)
    .set({ status: "declined", respondedAt: now })
    .where(
      and(
        eq(spaceOwnershipTransfers.id, targetTransferId),
        eq(spaceOwnershipTransfers.spaceId, spaceId),
        eq(spaceOwnershipTransfers.fromAccountId, fromAccountId),
        eq(spaceOwnershipTransfers.toAccountId, toAccountId),
        eq(spaceOwnershipTransfers.status, "pending"),
        spaceLive,
        accountNotDeleting,
      ),
    )
    .returning({ id: spaceOwnershipTransfers.id });

  const claimed = sql<boolean>`exists (select 1 from ${spaceOwnershipTransfers} where ${spaceOwnershipTransfers.id} = ${targetTransferId} and ${spaceOwnershipTransfers.status} = 'declined' and ${spaceOwnershipTransfers.respondedAt} = ${now} and ${spaceOwnershipTransfers.toAccountId} = ${toAccountId})`;

  const insertNotification = db.insert(accountNotifications).select(
    db
      .select({
        id: sql`${uuidv7(now)}`.as("id"),
        accountId: sql`${fromAccountId}`.as("account_id"),
        kind: sql`'transfer_declined'`.as("kind"),
        payload: sql`${serializeTransferDecisionPayload({
          spaceId,
          spaceName: spaceRow.name,
          spaceColor: spaceColorSchema.parse(spaceRow.color),
          actorAccountId: toAccountId,
          actorName: recipientName,
        })}`.as("payload"),
        readAt: sql`null`.as("read_at"),
        createdAt: sql`${now}`.as("created_at"),
      })
      .from(sql`(select 1)`)
      .where(claimed),
  );

  const [claimedRows] = await db.batch([claimDecline, insertNotification]);
  if (claimedRows.length > 0) return { ok: true };

  const [stillAllowed] = await db
    .select({ allowed: sql<number>`${accountNotDeleting}` })
    .from(sql`(select 1)`);
  if (!stillAllowed?.allowed) return { ok: false, reason: "account_deleting" };

  const raced = await loadRecipientTransfer(db, spaceId, toAccountId, transferId);
  if (!raced.ok) return raced;
  return { ok: false, reason: "transfer_not_pending" };
}
