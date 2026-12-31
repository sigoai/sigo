import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";

import {
  workspaceColorSchema,
  workspaceInviteRoleSchema,
  type WorkspaceInboxAccessRequestItem,
  type WorkspaceInboxInvitationItem,
  type WorkspaceInboxItem,
  type WorkspaceInboxOwnershipTransferItem,
} from "../contract.ts";
import { normalizeInvitationEmail } from "../domain/invitation-token.ts";
import type { AccountInboxDeps, CallerProfile } from "./inbox-types.ts";
import {
  checkCanJoinWorkspace,
  checkCanOwnWorkspace,
  countOwnedWorkspaces,
} from "./member-admission.ts";
import type { MemberProfiles } from "./member-store.ts";
import {
  workspaceAccessRequests,
  workspaceInvitations,
  workspaceMemberships,
  workspaceOwnershipTransfers,
  workspaces,
} from "./schema.ts";
import type { WorkspacesDatabase } from "./workspace-queries.ts";

// Actionable Inbox rows derived live from source tables: pending invitations, pending Access
// requests, and pending ownership transfers. Nothing is copied, so acting on any device resolves the
// row everywhere at once (ADR-0052).

/**
 * Derives pending, non-expired invitations for the caller's verified email in live Workspaces they are not already in.
 * Returns empty when the Account's email is unverified.
 */
export async function listPendingInvitationsForInbox(
  db: WorkspacesDatabase,
  deps: AccountInboxDeps,
  accountId: string,
  caller: CallerProfile | undefined,
  now: number,
): Promise<WorkspaceInboxInvitationItem[]> {
  if (!caller || !caller.emailVerified) return [];
  const normalizedEmail = normalizeInvitationEmail(caller.email);
  const alreadyMember = sql<boolean>`exists (select 1 from ${workspaceMemberships} where ${workspaceMemberships.workspaceId} = ${workspaceInvitations.workspaceId} and ${workspaceMemberships.accountId} = ${accountId})`;

  const rows = await db
    .select({
      id: workspaceInvitations.id,
      workspaceId: workspaces.id,
      workspaceName: workspaces.name,
      workspaceColor: workspaces.color,
      invitedBy: workspaceInvitations.invitedBy,
      role: workspaceInvitations.role,
      createdAt: workspaceInvitations.createdAt,
      expiresAt: workspaceInvitations.expiresAt,
    })
    .from(workspaceInvitations)
    .innerJoin(workspaces, eq(workspaces.id, workspaceInvitations.workspaceId))
    .where(
      and(
        eq(workspaceInvitations.email, normalizedEmail),
        eq(workspaceInvitations.status, "pending"),
        gt(workspaceInvitations.expiresAt, now),
        isNull(workspaces.deletedAt),
        sql`not ${alreadyMember}`,
      ),
    )
    .orderBy(desc(workspaceInvitations.createdAt), desc(workspaceInvitations.id));

  if (rows.length === 0) return [];

  const hasMemberInvite = rows.some((row) => row.role === "member");
  const [inviterProfiles, canJoinMember] = await Promise.all([
    deps.memberProfiles([...new Set(rows.map((row) => row.invitedBy))]),
    hasMemberInvite ? checkCanJoinWorkspace(db, deps.entitlement, accountId, "member") : true,
  ]);
  const inviterNames = new Map(inviterProfiles.map((profile) => [profile.id, profile.name]));

  return rows.map((row) => {
    const role = workspaceInviteRoleSchema.parse(row.role);
    return {
      kind: "invitation" as const,
      id: row.id,
      workspace: {
        id: row.workspaceId,
        name: row.workspaceName,
        color: workspaceColorSchema.parse(row.workspaceColor),
      },
      inviterName: inviterNames.get(row.invitedBy) ?? "Someone",
      role,
      canJoin: role === "guest" ? true : canJoinMember,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
    };
  });
}

/**
 * Derives pending Access requests for every live Workspace where `accountId` may invite
 * (Owner always; Member while `members_can_invite` is on; never Guests).
 */
export async function listPendingAccessRequestsForInbox(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
): Promise<WorkspaceInboxAccessRequestItem[]> {
  const requesterAlreadyMember = sql<boolean>`exists (select 1 from ${workspaceMemberships} m2 where m2.workspace_id = ${workspaceAccessRequests.workspaceId} and m2.account_id = ${workspaceAccessRequests.accountId})`;

  const rows = await db
    .select({
      id: workspaceAccessRequests.id,
      workspaceId: workspaces.id,
      workspaceName: workspaces.name,
      workspaceColor: workspaces.color,
      requesterAccountId: workspaceAccessRequests.accountId,
      message: workspaceAccessRequests.message,
      createdAt: workspaceAccessRequests.createdAt,
    })
    .from(workspaceAccessRequests)
    .innerJoin(workspaces, eq(workspaces.id, workspaceAccessRequests.workspaceId))
    .innerJoin(
      workspaceMemberships,
      and(
        eq(workspaceMemberships.workspaceId, workspaces.id),
        eq(workspaceMemberships.accountId, accountId),
        eq(workspaceMemberships.paused, 0),
      ),
    )
    .where(
      and(
        eq(workspaceAccessRequests.status, "pending"),
        isNull(workspaces.deletedAt),
        or(
          eq(workspaceMemberships.role, "owner"),
          and(eq(workspaceMemberships.role, "member"), eq(workspaces.membersCanInvite, true)),
        ),
        sql`not ${requesterAlreadyMember}`,
      ),
    )
    .orderBy(desc(workspaceAccessRequests.createdAt), desc(workspaceAccessRequests.id));

  if (rows.length === 0) return [];

  const requesterProfiles = await profiles([...new Set(rows.map((row) => row.requesterAccountId))]);
  const profileMap = new Map(requesterProfiles.map((profile) => [profile.id, profile]));

  return rows.map((row) => {
    const profile = profileMap.get(row.requesterAccountId);
    return {
      kind: "access_request" as const,
      id: row.id,
      workspace: {
        id: row.workspaceId,
        name: row.workspaceName,
        color: workspaceColorSchema.parse(row.workspaceColor),
      },
      requester: {
        accountId: row.requesterAccountId,
        name: profile?.name ?? "Someone",
        email: profile?.email ?? "",
      },
      message: row.message,
      createdAt: row.createdAt,
    };
  });
}

/**
 * Derives pending ownership transfer requests addressed to `accountId` in live Workspaces where the caller is still an
 * active `member` and the initiator is still the `owner`.
 */
export async function listPendingTransfersForInbox(
  db: WorkspacesDatabase,
  deps: AccountInboxDeps,
  accountId: string,
): Promise<WorkspaceInboxOwnershipTransferItem[]> {
  const fromStillOwner = sql<boolean>`exists (select 1 from ${workspaceMemberships} where ${workspaceMemberships.workspaceId} = ${workspaceOwnershipTransfers.workspaceId} and ${workspaceMemberships.accountId} = ${workspaceOwnershipTransfers.fromAccountId} and ${workspaceMemberships.role} = 'owner')`;
  const toStillMember = sql<boolean>`exists (select 1 from ${workspaceMemberships} where ${workspaceMemberships.workspaceId} = ${workspaceOwnershipTransfers.workspaceId} and ${workspaceMemberships.accountId} = ${accountId} and ${workspaceMemberships.role} = 'member' and ${workspaceMemberships.paused} = 0)`;

  const rows = await db
    .select({
      id: workspaceOwnershipTransfers.id,
      workspaceId: workspaces.id,
      workspaceName: workspaces.name,
      workspaceColor: workspaces.color,
      fromAccountId: workspaceOwnershipTransfers.fromAccountId,
      createdAt: workspaceOwnershipTransfers.createdAt,
    })
    .from(workspaceOwnershipTransfers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceOwnershipTransfers.workspaceId))
    .where(
      and(
        eq(workspaceOwnershipTransfers.toAccountId, accountId),
        eq(workspaceOwnershipTransfers.status, "pending"),
        eq(workspaces.ownerAccountId, workspaceOwnershipTransfers.fromAccountId),
        isNull(workspaces.deletedAt),
        fromStillOwner,
        toStillMember,
      ),
    )
    .orderBy(desc(workspaceOwnershipTransfers.createdAt), desc(workspaceOwnershipTransfers.id));

  if (rows.length === 0) return [];

  const [fromProfiles, ownedWorkspaceCount] = await Promise.all([
    deps.memberProfiles([...new Set(rows.map((row) => row.fromAccountId))]),
    countOwnedWorkspaces(db, accountId),
  ]);
  const canOwn = await checkCanOwnWorkspace(db, deps.entitlement, accountId, ownedWorkspaceCount);
  const fromNames = new Map(fromProfiles.map((profile) => [profile.id, profile.name]));

  return rows.map((row) => ({
    kind: "ownership_transfer" as const,
    id: row.id,
    workspace: {
      id: row.workspaceId,
      name: row.workspaceName,
      color: workspaceColorSchema.parse(row.workspaceColor),
    },
    fromName: fromNames.get(row.fromAccountId) ?? "Someone",
    canOwn,
    ownedWorkspaceCount,
    createdAt: row.createdAt,
  }));
}

/** Merge the derived actionable rows into one newest-first list for the account-level Inbox. */
export function sortInboxItems(items: WorkspaceInboxItem[]): WorkspaceInboxItem[] {
  return items.toSorted(
    (left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id),
  );
}
