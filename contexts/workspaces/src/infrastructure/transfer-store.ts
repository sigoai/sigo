import { and, eq, isNull, ne, sql, type SQL } from "drizzle-orm";

import type { WorkspaceEntitlement } from "../application/workspace-entitlement.ts";
import {
  MAX_WORKSPACES_PER_OWNER,
  workspaceColorSchema,
  workspaceOwnershipTransferSchema,
  workspaceRoleSchema,
  type Workspace,
  type WorkspaceOwnershipTransfer,
  type WorkspaceRole,
} from "../contract.ts";
import { serializeTransferDecisionPayload } from "../domain/account-notification-payload.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import { roleRefusal } from "../domain/workspace-roles.ts";
import { checkCanOwnWorkspace } from "./member-admission.ts";
import { viewerRole, type MemberProfiles } from "./member-store.ts";
import {
  accountNotifications,
  workspaceKeyAliases,
  workspaceMemberEvents,
  workspaceMemberships,
  workspaceOwnershipTransfers,
  workspaces,
} from "./schema.ts";
import {
  findWorkspace,
  liveOwnedCount,
  ownerKeyTaken,
  type WorkspacesDatabase,
  type WriteContext,
} from "./workspace-queries.ts";

// Atomic D1 reads and writes for Workspace ownership transfers (ADR-0046, ADR-0052, SIGO-591).
// At most one pending transfer may exist per Workspace (partial unique index). Accepting runs in one `db.batch([...])`
// that claims the pending row, writes the `transferred` event and `transfer_accepted` notification, demotes the old
// Owner to Member, promotes the recipient to Owner, updates `workspaces.owner_account_id` without bumping `version`, and
// transfers non-conflicting key aliases.

export interface WorkspaceTransferPushInput {
  readonly recipientAccountId: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly fromName: string;
  readonly transferId: string;
}

export type SendWorkspaceTransferPush = (input: WorkspaceTransferPushInput) => Promise<void>;

export interface TransferStoreDeps {
  readonly memberProfiles: MemberProfiles;
  readonly entitlement: WorkspaceEntitlement;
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

export type GetWorkspaceTransferResult =
  | { readonly ok: true; readonly transfer: WorkspaceOwnershipTransfer | null }
  | TransferStoreRefusal;

export type CreateWorkspaceTransferResult =
  | { readonly ok: true; readonly transfer: WorkspaceOwnershipTransfer }
  | TransferStoreRefusal;

export type CancelWorkspaceTransferResult =
  | { readonly ok: true; readonly canceled: boolean }
  | TransferStoreRefusal;

export type AcceptWorkspaceTransferResult =
  | { readonly ok: true; readonly workspace: Workspace }
  | TransferStoreRefusal;

export type DeclineWorkspaceTransferResult = { readonly ok: true } | TransferStoreRefusal;

async function memberRole(
  db: WorkspacesDatabase,
  workspaceId: string,
  accountId: string,
): Promise<WorkspaceRole | undefined> {
  const [row] = await db
    .select({ role: workspaceMemberships.role })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, accountId),
      ),
    );
  return row ? workspaceRoleSchema.parse(row.role) : undefined;
}

async function formatTransfer(
  profiles: MemberProfiles,
  row: {
    readonly id: string;
    readonly workspaceId: string;
    readonly fromAccountId: string;
    readonly toAccountId: string;
    readonly createdAt: number;
  },
): Promise<WorkspaceOwnershipTransfer> {
  const list = await profiles([row.fromAccountId, row.toAccountId]);
  const names = new Map(list.map((profile) => [profile.id, profile.name]));
  return workspaceOwnershipTransferSchema.parse({
    id: row.id,
    workspaceId: row.workspaceId,
    fromAccountId: row.fromAccountId,
    fromName: names.get(row.fromAccountId) ?? "Someone",
    toAccountId: row.toAccountId,
    toName: names.get(row.toAccountId) ?? "Someone",
    createdAt: row.createdAt,
  });
}

function liveOwnedWorkspaceExists(
  db: WorkspacesDatabase,
  workspaceId: string,
  ownerAccountId: string,
): SQL<boolean> {
  const query = db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.id, workspaceId),
        eq(workspaces.ownerAccountId, ownerAccountId),
        isNull(workspaces.deletedAt),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

function activeRoleExists(
  db: WorkspacesDatabase,
  workspaceId: string,
  accountId: string,
  role: WorkspaceRole,
): SQL<boolean> {
  const query = db
    .select({ accountId: workspaceMemberships.accountId })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, accountId),
        eq(workspaceMemberships.role, role),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

function pendingTransferExists(db: WorkspacesDatabase, workspaceId: string): SQL<boolean> {
  const query = db
    .select({ id: workspaceOwnershipTransfers.id })
    .from(workspaceOwnershipTransfers)
    .where(
      and(
        eq(workspaceOwnershipTransfers.workspaceId, workspaceId),
        eq(workspaceOwnershipTransfers.status, "pending"),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

/** Reads the Workspace's active pending ownership transfer (Owner only), or null when none is pending. */
export async function getPendingWorkspaceTransfer(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
  workspaceId: string,
): Promise<GetWorkspaceTransferResult> {
  const viewer = await viewerRole(db, accountId, workspaceId);
  if (!viewer) return { ok: false, reason: "not_found" };
  const denied = roleRefusal(viewer, "owner");
  if (denied) return { ok: false, reason: denied };

  const [row] = await db
    .select({
      id: workspaceOwnershipTransfers.id,
      workspaceId: workspaceOwnershipTransfers.workspaceId,
      fromAccountId: workspaceOwnershipTransfers.fromAccountId,
      toAccountId: workspaceOwnershipTransfers.toAccountId,
      createdAt: workspaceOwnershipTransfers.createdAt,
    })
    .from(workspaceOwnershipTransfers)
    .where(
      and(
        eq(workspaceOwnershipTransfers.workspaceId, workspaceId),
        eq(workspaceOwnershipTransfers.fromAccountId, accountId),
        eq(workspaceOwnershipTransfers.status, "pending"),
      ),
    );
  if (!row) return { ok: true, transfer: null };
  return { ok: true, transfer: await formatTransfer(profiles, row) };
}

/**
 * Initiates an ownership transfer to `toAccountId` (Owner only). Only active `member` accounts are eligible (never
 * Guests, the Owner, or non-members), and at most one pending transfer may exist per Workspace.
 */
export async function createWorkspaceTransfer(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  write: WriteContext,
  input: { readonly id: string; readonly toAccountId: string },
  notifyTransferPush?: SendWorkspaceTransferPush,
): Promise<CreateWorkspaceTransferResult> {
  const { accountId: ownerAccountId, now, accountNotDeleting } = write;
  const { id: workspaceId, toAccountId } = input;

  const diagnose = async (): Promise<TransferStoreRefusal | undefined> => {
    const viewer = await viewerRole(db, ownerAccountId, workspaceId);
    if (!viewer) return { ok: false, reason: "not_found" };
    const denied = roleRefusal(viewer, "owner");
    if (denied) return { ok: false, reason: denied };
    if (toAccountId === ownerAccountId) return { ok: false, reason: "invalid_transfer_target" };
    const targetRole = await memberRole(db, workspaceId, toAccountId);
    if (targetRole !== "member") return { ok: false, reason: "invalid_transfer_target" };
    const [existing] = await db
      .select({ id: workspaceOwnershipTransfers.id })
      .from(workspaceOwnershipTransfers)
      .where(
        and(
          eq(workspaceOwnershipTransfers.workspaceId, workspaceId),
          eq(workspaceOwnershipTransfers.status, "pending"),
        ),
      );
    if (existing) return { ok: false, reason: "transfer_already_pending" };
    return undefined;
  };

  const before = await diagnose();
  if (before) return before;

  const transferId = uuidv7(now);
  const workspaceLive = liveOwnedWorkspaceExists(db, workspaceId, ownerAccountId);
  const targetIsMember = activeRoleExists(db, workspaceId, toAccountId, "member");
  const hasPending = pendingTransferExists(db, workspaceId);

  const insertTransfer = db
    .insert(workspaceOwnershipTransfers)
    .select(
      db
        .select({
          id: sql`${transferId}`.as("id"),
          workspaceId: sql`${workspaceId}`.as("workspace_id"),
          fromAccountId: sql`${ownerAccountId}`.as("from_account_id"),
          toAccountId: sql`${toAccountId}`.as("to_account_id"),
          status: sql`'pending'`.as("status"),
          createdAt: sql`${now}`.as("created_at"),
          respondedAt: sql`null`.as("responded_at"),
        })
        .from(sql`(select 1)`)
        .where(and(workspaceLive, targetIsMember, sql`not ${hasPending}`, accountNotDeleting)),
    )
    .returning({
      id: workspaceOwnershipTransfers.id,
      workspaceId: workspaceOwnershipTransfers.workspaceId,
      fromAccountId: workspaceOwnershipTransfers.fromAccountId,
      toAccountId: workspaceOwnershipTransfers.toAccountId,
      createdAt: workspaceOwnershipTransfers.createdAt,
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
      const [workspaceRow] = await db
        .select({ name: workspaces.name })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId));
      if (workspaceRow) {
        await notifyTransferPush({
          recipientAccountId: transfer.toAccountId,
          workspaceId: transfer.workspaceId,
          workspaceName: workspaceRow.name,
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

/** Cancels the Workspace's pending ownership transfer (Owner only). Idempotent when no transfer is pending. */
export async function cancelWorkspaceTransfer(
  db: WorkspacesDatabase,
  write: WriteContext,
  workspaceId: string,
): Promise<CancelWorkspaceTransferResult> {
  const { accountId: ownerAccountId, now, accountNotDeleting } = write;

  const viewer = await viewerRole(db, ownerAccountId, workspaceId);
  if (!viewer) return { ok: false, reason: "not_found" };
  const denied = roleRefusal(viewer, "owner");
  if (denied) return { ok: false, reason: denied };

  const updated = await db
    .update(workspaceOwnershipTransfers)
    .set({ status: "canceled", respondedAt: now })
    .where(
      and(
        eq(workspaceOwnershipTransfers.workspaceId, workspaceId),
        eq(workspaceOwnershipTransfers.fromAccountId, ownerAccountId),
        eq(workspaceOwnershipTransfers.status, "pending"),
        liveOwnedWorkspaceExists(db, workspaceId, ownerAccountId),
        accountNotDeleting,
      ),
    )
    .returning({ id: workspaceOwnershipTransfers.id });

  if (updated.length > 0) return { ok: true, canceled: true };

  const [stillAllowed] = await db
    .select({ allowed: sql<number>`${accountNotDeleting}` })
    .from(sql`(select 1)`);
  if (!stillAllowed?.allowed) return { ok: false, reason: "account_deleting" };

  const afterViewer = await viewerRole(db, ownerAccountId, workspaceId);
  if (!afterViewer) return { ok: false, reason: "not_found" };
  const afterDenied = roleRefusal(afterViewer, "owner");
  if (afterDenied) return { ok: false, reason: afterDenied };

  return { ok: true, canceled: false };
}

/** Finds the target transfer row for `accept` or `decline`, verifying the Workspace is live and the caller is the recipient. */
async function loadRecipientTransfer(
  db: WorkspacesDatabase,
  workspaceId: string,
  toAccountId: string,
  transferId?: string,
) {
  const [workspaceRow] = await db
    .select({
      id: workspaces.id,
      ownerAccountId: workspaces.ownerAccountId,
      name: workspaces.name,
      key: workspaces.key,
      color: workspaces.color,
    })
    .from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), isNull(workspaces.deletedAt)));
  if (!workspaceRow) return { ok: false as const, reason: "not_found" as const };

  const callerRole = await memberRole(db, workspaceId, toAccountId);
  if (!callerRole) return { ok: false as const, reason: "not_found" as const };

  const [transfer] = await db
    .select({
      id: workspaceOwnershipTransfers.id,
      fromAccountId: workspaceOwnershipTransfers.fromAccountId,
      toAccountId: workspaceOwnershipTransfers.toAccountId,
      status: workspaceOwnershipTransfers.status,
    })
    .from(workspaceOwnershipTransfers)
    .where(
      and(
        eq(workspaceOwnershipTransfers.workspaceId, workspaceId),
        eq(workspaceOwnershipTransfers.toAccountId, toAccountId),
        transferId === undefined
          ? eq(workspaceOwnershipTransfers.status, "pending")
          : eq(workspaceOwnershipTransfers.id, transferId),
      ),
    );
  if (!transfer) return { ok: false as const, reason: "not_found" as const };
  if (transfer.status !== "pending") {
    return { ok: false as const, reason: "transfer_not_pending" as const };
  }
  return { ok: true as const, workspaceRow, callerRole, transfer };
}

/**
 * Accepts a pending ownership transfer addressed to `write.accountId`. Verifies `entitlement.canOwnWorkspace` and key
 * availability, then atomically swaps the Owner/Member roles, updates `workspaces.owner_account_id` without bumping
 * `version`, transfers non-conflicting key aliases, logs a `transferred` event, and notifies the previous Owner.
 */
export async function acceptWorkspaceTransfer(
  db: WorkspacesDatabase,
  deps: TransferStoreDeps,
  write: WriteContext,
  input: { readonly id: string; readonly transferId?: string | undefined },
): Promise<AcceptWorkspaceTransferResult> {
  const { accountId: toAccountId, now, accountNotDeleting } = write;
  const { id: workspaceId, transferId } = input;

  const loaded = await loadRecipientTransfer(db, workspaceId, toAccountId, transferId);
  if (!loaded.ok) return loaded;

  const { workspaceRow, callerRole, transfer } = loaded;
  if (callerRole !== "member") return { ok: false, reason: "invalid_transfer_target" };
  if (workspaceRow.ownerAccountId !== transfer.fromAccountId) {
    return { ok: false, reason: "transfer_not_pending" };
  }

  if (!(await checkCanOwnWorkspace(db, deps.entitlement, toAccountId))) {
    return { ok: false, reason: "limit_reached" };
  }

  const [recipientProfile] = await deps.memberProfiles([toAccountId]);
  const recipientName = recipientProfile?.name ?? "Someone";
  const fromAccountId = transfer.fromAccountId;
  const targetTransferId = transfer.id;

  const workspaceLive = liveOwnedWorkspaceExists(db, workspaceId, fromAccountId);
  const fromIsOwner = activeRoleExists(db, workspaceId, fromAccountId, "owner");
  const toIsMember = activeRoleExists(db, workspaceId, toAccountId, "member");
  const keyTaken = ownerKeyTaken(db, toAccountId, workspaceRow.key, workspaceId);
  const ownedCount = liveOwnedCount(db, toAccountId);

  const claimTransfer = db
    .update(workspaceOwnershipTransfers)
    .set({ status: "accepted", respondedAt: now })
    .where(
      and(
        eq(workspaceOwnershipTransfers.id, targetTransferId),
        eq(workspaceOwnershipTransfers.workspaceId, workspaceId),
        eq(workspaceOwnershipTransfers.fromAccountId, fromAccountId),
        eq(workspaceOwnershipTransfers.toAccountId, toAccountId),
        eq(workspaceOwnershipTransfers.status, "pending"),
        workspaceLive,
        fromIsOwner,
        toIsMember,
        sql`not ${keyTaken}`,
        sql`${ownedCount} < ${MAX_WORKSPACES_PER_OWNER}`,
        accountNotDeleting,
      ),
    )
    .returning({ id: workspaceOwnershipTransfers.id });

  const claimed = sql<boolean>`exists (select 1 from ${workspaceOwnershipTransfers} where ${workspaceOwnershipTransfers.id} = ${targetTransferId} and ${workspaceOwnershipTransfers.status} = 'accepted' and ${workspaceOwnershipTransfers.respondedAt} = ${now} and ${workspaceOwnershipTransfers.toAccountId} = ${toAccountId})`;

  const insertEvent = db.insert(workspaceMemberEvents).select(
    db
      .select({
        id: sql`${uuidv7(now)}`.as("id"),
        workspaceId: workspaceMemberships.workspaceId,
        kind: sql`'transferred'`.as("kind"),
        actorAccountId: sql`${fromAccountId}`.as("actor_account_id"),
        subjectAccountId: sql`${toAccountId}`.as("subject_account_id"),
        subjectEmail: sql`null`.as("subject_email"),
        role: sql`'owner'`.as("role"),
        via: sql`'transfer'`.as("via"),
        createdAt: sql`${now}`.as("created_at"),
      })
      .from(workspaceMemberships)
      .where(
        and(
          eq(workspaceMemberships.workspaceId, workspaceId),
          eq(workspaceMemberships.accountId, fromAccountId),
          eq(workspaceMemberships.role, "owner"),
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
          workspaceId,
          workspaceName: workspaceRow.name,
          workspaceColor: workspaceColorSchema.parse(workspaceRow.color),
          actorAccountId: toAccountId,
          actorName: recipientName,
        })}`.as("payload"),
        readAt: sql`null`.as("read_at"),
        createdAt: sql`${now}`.as("created_at"),
      })
      .from(workspaceMemberships)
      .where(
        and(
          eq(workspaceMemberships.workspaceId, workspaceId),
          eq(workspaceMemberships.accountId, fromAccountId),
          eq(workspaceMemberships.role, "owner"),
          claimed,
        ),
      ),
  );

  // Demote the previous Owner before promoting the recipient so the partial unique index on `(workspace_id) WHERE role = 'owner'` holds at every step.
  const demoteOldOwner = db
    .update(workspaceMemberships)
    .set({ role: "member" })
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, fromAccountId),
        eq(workspaceMemberships.role, "owner"),
        claimed,
      ),
    );

  const promoteNewOwner = db
    .update(workspaceMemberships)
    .set({ role: "owner" })
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, toAccountId),
        eq(workspaceMemberships.role, "member"),
        claimed,
      ),
    );

  // Ownership transfer is a membership operation and intentionally preserves `workspaces.version` (ADR-0052).
  const updateWorkspaceOwner = db
    .update(workspaces)
    .set({
      ownerAccountId: toAccountId,
      rosterVersion: sql`${workspaces.rosterVersion} + 1`,
      updatedAt: now,
    })
    .where(
      and(
        eq(workspaces.id, workspaceId),
        eq(workspaces.ownerAccountId, fromAccountId),
        isNull(workspaces.deletedAt),
        claimed,
      ),
    );

  // Drop former-key aliases that collide with keys the new Owner already holds, then move the remaining aliases.
  const aliasCollidesWithNewOwner = sql<boolean>`(
    exists (select 1 from ${workspaces} where ${workspaces.ownerAccountId} = ${toAccountId} and ${workspaces.key} = ${workspaceKeyAliases.key} and ${ne(workspaces.id, workspaceId)})
    or exists (select 1 from ${workspaceKeyAliases} as existing_alias where existing_alias.owner_account_id = ${toAccountId} and existing_alias.key = ${workspaceKeyAliases.key} and existing_alias.workspace_id <> ${workspaceId})
  )`;

  const deleteConflictingAliases = db
    .delete(workspaceKeyAliases)
    .where(
      and(
        eq(workspaceKeyAliases.workspaceId, workspaceId),
        eq(workspaceKeyAliases.ownerAccountId, fromAccountId),
        aliasCollidesWithNewOwner,
        claimed,
      ),
    );

  const moveRemainingAliases = db
    .update(workspaceKeyAliases)
    .set({ ownerAccountId: toAccountId })
    .where(
      and(
        eq(workspaceKeyAliases.workspaceId, workspaceId),
        eq(workspaceKeyAliases.ownerAccountId, fromAccountId),
        claimed,
      ),
    );

  const diagnose = db
    .select({
      live: sql<number>`${workspaceLive}`,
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
      updateWorkspaceOwner,
      deleteConflictingAliases,
      moveRemainingAliases,
      diagnose,
    ]);
  } catch (error) {
    // A concurrent Workspace creation by the new Owner using the same key can trip `workspaces_owner_key_idx`.
    const [state] = await diagnose;
    if (state?.keyTaken) return { ok: false, reason: "key_taken" };
    throw error;
  }

  if (claimedRows.length > 0) {
    const workspace = await findWorkspace(db, toAccountId, workspaceId);
    if (workspace) return { ok: true, workspace };
  }

  const [state] = diagnosticRows;
  if (!state?.allowed) return { ok: false, reason: "account_deleting" };
  if (state.keyTaken) return { ok: false, reason: "key_taken" };
  if ((state.owned ?? 0) >= MAX_WORKSPACES_PER_OWNER) return { ok: false, reason: "limit_reached" };
  const raced = await loadRecipientTransfer(db, workspaceId, toAccountId, transferId);
  if (!raced.ok) return raced;
  return { ok: false, reason: "transfer_not_pending" };
}

/**
 * Declines a pending ownership transfer addressed to `write.accountId` and notifies the Owner in Inbox `Done`.
 */
export async function declineWorkspaceTransfer(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  write: WriteContext,
  input: { readonly id: string; readonly transferId?: string | undefined },
): Promise<DeclineWorkspaceTransferResult> {
  const { accountId: toAccountId, now, accountNotDeleting } = write;
  const { id: workspaceId, transferId } = input;

  const loaded = await loadRecipientTransfer(db, workspaceId, toAccountId, transferId);
  if (!loaded.ok) return loaded;

  const { workspaceRow, transfer } = loaded;
  const [recipientProfile] = await profiles([toAccountId]);
  const recipientName = recipientProfile?.name ?? "Someone";
  const fromAccountId = transfer.fromAccountId;
  const targetTransferId = transfer.id;
  const workspaceLive = liveOwnedWorkspaceExists(db, workspaceId, fromAccountId);

  const claimDecline = db
    .update(workspaceOwnershipTransfers)
    .set({ status: "declined", respondedAt: now })
    .where(
      and(
        eq(workspaceOwnershipTransfers.id, targetTransferId),
        eq(workspaceOwnershipTransfers.workspaceId, workspaceId),
        eq(workspaceOwnershipTransfers.fromAccountId, fromAccountId),
        eq(workspaceOwnershipTransfers.toAccountId, toAccountId),
        eq(workspaceOwnershipTransfers.status, "pending"),
        workspaceLive,
        accountNotDeleting,
      ),
    )
    .returning({ id: workspaceOwnershipTransfers.id });

  const claimed = sql<boolean>`exists (select 1 from ${workspaceOwnershipTransfers} where ${workspaceOwnershipTransfers.id} = ${targetTransferId} and ${workspaceOwnershipTransfers.status} = 'declined' and ${workspaceOwnershipTransfers.respondedAt} = ${now} and ${workspaceOwnershipTransfers.toAccountId} = ${toAccountId})`;

  const insertNotification = db.insert(accountNotifications).select(
    db
      .select({
        id: sql`${uuidv7(now)}`.as("id"),
        accountId: sql`${fromAccountId}`.as("account_id"),
        kind: sql`'transfer_declined'`.as("kind"),
        payload: sql`${serializeTransferDecisionPayload({
          workspaceId,
          workspaceName: workspaceRow.name,
          workspaceColor: workspaceColorSchema.parse(workspaceRow.color),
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

  const raced = await loadRecipientTransfer(db, workspaceId, toAccountId, transferId);
  if (!raced.ok) return raced;
  return { ok: false, reason: "transfer_not_pending" };
}
