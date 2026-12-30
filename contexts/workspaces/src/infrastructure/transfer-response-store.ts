import { and, eq, isNull, ne, sql } from "drizzle-orm";

import { MAX_WORKSPACES_PER_OWNER, workspaceColorSchema } from "../contract.ts";
import { serializeTransferDecisionPayload } from "../domain/account-notification-payload.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import { admissionProof } from "./lark-admission.ts";
import { checkCanOwnWorkspace } from "./member-admission.ts";
import type { MemberProfiles } from "./member-store.ts";
import {
  accountNotifications,
  workspaceKeyAliases,
  workspaceMemberEvents,
  workspaceMemberships,
  workspaceOwnershipTransfers,
  workspaces,
} from "./schema.ts";
import { activeRoleExists, liveOwnedWorkspaceExists, memberRole } from "./transfer-shared.ts";
import type {
  AcceptWorkspaceTransferResult,
  DeclineWorkspaceTransferResult,
  TransferStoreDeps,
} from "./transfer-types.ts";
import {
  findWorkspace,
  liveOwnedCount,
  ownerKeyTaken,
  type WorkspacesDatabase,
  type WriteContext,
} from "./workspace-queries.ts";

// The recipient's side of an ownership transfer: finding the addressed offer and accepting or declining
// it atomically (ADR-0046, ADR-0052, SIGO-591).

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
    .set({ role: "member", ...admissionProof(db, workspaceId, fromAccountId).promotion(now) })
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
    .set({ role: "owner", verifiedAt: null, verificationDeadline: null })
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
