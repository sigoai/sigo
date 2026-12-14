import { and, eq, sql } from "drizzle-orm";

import { uuidv7 } from "../domain/uuidv7.ts";
import { roleRefusal } from "../domain/workspace-roles.ts";
import { viewerRole, type MemberProfiles } from "./member-store.ts";
import { workspaceOwnershipTransfers, workspaces } from "./schema.ts";
import {
  activeRoleExists,
  formatTransfer,
  liveOwnedWorkspaceExists,
  memberRole,
  pendingTransferExists,
} from "./transfer-shared.ts";
import type {
  CancelWorkspaceTransferResult,
  CreateWorkspaceTransferResult,
  GetWorkspaceTransferResult,
  SendWorkspaceTransferPush,
  TransferStoreRefusal,
} from "./transfer-types.ts";
import type { WorkspacesDatabase, WriteContext } from "./workspace-queries.ts";

// The Owner's side of an ownership transfer: reading the pending offer, creating it, and canceling it.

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
