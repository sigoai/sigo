import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";

import type { WorkspaceEntitlement } from "../application/workspace-entitlement.ts";
import {
  accountNotificationSchema,
  workspaceColorSchema,
  workspaceInviteRoleSchema,
  type AccountNotification,
  type MarkNotificationReadOutput,
  type WorkspaceInboxAccessRequestItem,
  type WorkspaceInboxInvitationItem,
  type WorkspaceInboxItem,
  type WorkspaceInboxOutput,
  type WorkspaceInboxOwnershipTransferItem,
} from "../contract.ts";
import {
  accessRequestDecisionPayloadSchema,
  invitationAcceptedPayloadSchema,
  removedFromWorkspacePayloadSchema,
  transferDecisionPayloadSchema,
  type AccessRequestDecisionNotificationPayload,
  type InvitationAcceptedNotificationPayload,
  type RemovedFromWorkspaceNotificationPayload,
  type TransferDecisionNotificationPayload,
} from "../domain/account-notification-payload.ts";
import { normalizeInvitationEmail } from "../domain/invitation-token.ts";
import {
  checkCanJoinWorkspace,
  checkCanOwnWorkspace,
  countOwnedWorkspaces,
} from "./member-admission.ts";
import type { MemberProfiles } from "./member-store.ts";
import {
  accountNotifications,
  workspaceAccessRequests,
  workspaceInvitations,
  workspaceMemberships,
  workspaceOwnershipTransfers,
  workspaces,
} from "./schema.ts";
import type { WorkspacesDatabase } from "./workspace-queries.ts";

// Account-level Workspace Inbox queries and informational notification persistence (ADR-0052, SIGO-586).
// Actionable items are derived live from source tables (`workspace_invitations`; later tickets add
// `workspace_access_requests` and `workspace_transfers`) with no stored copies, so acting on any device resolves
// the item everywhere at once. Informational notifications live in `account_notifications` and clear when read.

const UNREAD_NOTIFICATIONS_LIMIT = 50;

export interface AccountInboxDeps {
  readonly memberProfiles: MemberProfiles;
  readonly entitlement: WorkspaceEntitlement;
}

interface CallerProfile {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly emailVerified: boolean;
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/**
 * Derives pending, non-expired invitations for the caller's verified email in live Workspaces they are not already in.
 * Returns empty when the Account's email is unverified.
 */
async function listPendingInvitationsForInbox(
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
async function listPendingAccessRequestsForInbox(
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
async function listPendingTransfersForInbox(
  db: WorkspacesDatabase,
  deps: AccountInboxDeps,
  accountId: string,
): Promise<WorkspaceInboxOwnershipTransferItem[]> {
  const fromStillOwner = sql<boolean>`exists (select 1 from ${workspaceMemberships} where ${workspaceMemberships.workspaceId} = ${workspaceOwnershipTransfers.workspaceId} and ${workspaceMemberships.accountId} = ${workspaceOwnershipTransfers.fromAccountId} and ${workspaceMemberships.role} = 'owner')`;
  const toStillMember = sql<boolean>`exists (select 1 from ${workspaceMemberships} where ${workspaceMemberships.workspaceId} = ${workspaceOwnershipTransfers.workspaceId} and ${workspaceMemberships.accountId} = ${accountId} and ${workspaceMemberships.role} = 'member')`;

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

async function listUnreadNotifications(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
): Promise<AccountNotification[]> {
  const rows = await db
    .select({
      id: accountNotifications.id,
      kind: accountNotifications.kind,
      payload: accountNotifications.payload,
      createdAt: accountNotifications.createdAt,
    })
    .from(accountNotifications)
    .where(and(eq(accountNotifications.accountId, accountId), isNull(accountNotifications.readAt)))
    .orderBy(desc(accountNotifications.createdAt), desc(accountNotifications.id))
    .limit(UNREAD_NOTIFICATIONS_LIMIT);

  if (rows.length === 0) return [];

  type ParsedRow =
    | {
        readonly id: string;
        readonly kind: "invitation_accepted";
        readonly payload: InvitationAcceptedNotificationPayload;
        readonly createdAt: number;
      }
    | {
        readonly id: string;
        readonly kind: "removed_from_workspace";
        readonly payload: RemovedFromWorkspaceNotificationPayload;
        readonly createdAt: number;
      }
    | {
        readonly id: string;
        readonly kind: "access_request_approved" | "access_request_declined";
        readonly payload: AccessRequestDecisionNotificationPayload;
        readonly createdAt: number;
      }
    | {
        readonly id: string;
        readonly kind: "transfer_accepted" | "transfer_declined";
        readonly payload: TransferDecisionNotificationPayload;
        readonly createdAt: number;
      };

  const parsedRows: ParsedRow[] = [];
  const actorIds = new Set<string>();

  for (const row of rows) {
    const raw = parseJson(row.payload);
    if (row.kind === "invitation_accepted") {
      const parsed = invitationAcceptedPayloadSchema.safeParse(raw);
      if (!parsed.success) continue;
      actorIds.add(parsed.data.actorAccountId);
      parsedRows.push({
        id: row.id,
        kind: "invitation_accepted",
        payload: parsed.data,
        createdAt: row.createdAt,
      });
    } else if (row.kind === "removed_from_workspace") {
      const parsed = removedFromWorkspacePayloadSchema.safeParse(raw);
      if (!parsed.success) continue;
      parsedRows.push({
        id: row.id,
        kind: "removed_from_workspace",
        payload: parsed.data,
        createdAt: row.createdAt,
      });
    } else if (row.kind === "access_request_approved" || row.kind === "access_request_declined") {
      const parsed = accessRequestDecisionPayloadSchema.safeParse(raw);
      if (!parsed.success) continue;
      actorIds.add(parsed.data.actorAccountId);
      parsedRows.push({
        id: row.id,
        kind: row.kind,
        payload: parsed.data,
        createdAt: row.createdAt,
      });
    } else if (row.kind === "transfer_accepted" || row.kind === "transfer_declined") {
      const parsed = transferDecisionPayloadSchema.safeParse(raw);
      if (!parsed.success) continue;
      actorIds.add(parsed.data.actorAccountId);
      parsedRows.push({
        id: row.id,
        kind: row.kind,
        payload: parsed.data,
        createdAt: row.createdAt,
      });
    }
  }

  const actorNames =
    actorIds.size > 0
      ? new Map((await profiles([...actorIds])).map((profile) => [profile.id, profile.name]))
      : new Map<string, string>();

  return parsedRows.map((row) => {
    if (row.kind === "invitation_accepted") {
      return accountNotificationSchema.parse({
        id: row.id,
        kind: "invitation_accepted",
        workspace: {
          id: row.payload.workspaceId,
          name: row.payload.workspaceName,
          color: row.payload.workspaceColor,
        },
        actorName: actorNames.get(row.payload.actorAccountId) ?? row.payload.actorName,
        createdAt: row.createdAt,
      });
    }
    if (
      row.kind === "access_request_approved" ||
      row.kind === "access_request_declined" ||
      row.kind === "transfer_accepted" ||
      row.kind === "transfer_declined"
    ) {
      return accountNotificationSchema.parse({
        id: row.id,
        kind: row.kind,
        workspace: {
          id: row.payload.workspaceId,
          name: row.payload.workspaceName,
          color: row.payload.workspaceColor,
        },
        actorName: actorNames.get(row.payload.actorAccountId) ?? row.payload.actorName,
        createdAt: row.createdAt,
      });
    }
    return accountNotificationSchema.parse({
      id: row.id,
      kind: "removed_from_workspace",
      workspace: {
        id: row.payload.workspaceId,
        name: row.payload.workspaceName,
        color: row.payload.workspaceColor,
      },
      createdAt: row.createdAt,
    });
  });
}

/**
 * Lists account-level Workspace Inbox actionable items (`Needs you`) and unread informational notifications (`Done`).
 * Newest first within each list. Future tickets extend `items` with ownership transfers (SIGO-591) without
 * changing the endpoint shape.
 */
export async function listAccountWorkspaceInbox(
  db: WorkspacesDatabase,
  deps: AccountInboxDeps,
  accountId: string,
  now: number,
): Promise<WorkspaceInboxOutput> {
  const [caller] = await deps.memberProfiles([accountId]);
  const [invitations, accessRequests, transfers, notifications] = await Promise.all([
    listPendingInvitationsForInbox(db, deps, accountId, caller, now),
    listPendingAccessRequestsForInbox(db, deps.memberProfiles, accountId),
    listPendingTransfersForInbox(db, deps, accountId),
    listUnreadNotifications(db, deps.memberProfiles, accountId),
  ]);

  const items: WorkspaceInboxItem[] = [...invitations, ...accessRequests, ...transfers].toSorted(
    (left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id),
  );
  return { items, notifications };
}

export type MarkNotificationReadResult =
  | { readonly ok: true; readonly output: MarkNotificationReadOutput }
  | { readonly ok: false; readonly reason: "not_found" };

/**
 * Marks one account notification as read. Idempotent when already read (returns the original `readAt`);
 * returns `not_found` for unknown IDs or notifications belonging to another Account.
 */
export async function markAccountNotificationRead(
  db: WorkspacesDatabase,
  accountId: string,
  notificationId: string,
  now: number,
): Promise<MarkNotificationReadResult> {
  const [existing] = await db
    .select({ id: accountNotifications.id, readAt: accountNotifications.readAt })
    .from(accountNotifications)
    .where(
      and(
        eq(accountNotifications.id, notificationId),
        eq(accountNotifications.accountId, accountId),
      ),
    );
  if (!existing) return { ok: false, reason: "not_found" };
  if (existing.readAt !== null) {
    return { ok: true, output: { id: existing.id, readAt: existing.readAt } };
  }

  const [updated] = await db
    .update(accountNotifications)
    .set({ readAt: now })
    .where(
      and(
        eq(accountNotifications.id, notificationId),
        eq(accountNotifications.accountId, accountId),
        isNull(accountNotifications.readAt),
      ),
    )
    .returning({ id: accountNotifications.id, readAt: accountNotifications.readAt });

  if (updated && updated.readAt !== null) {
    return { ok: true, output: { id: updated.id, readAt: updated.readAt } };
  }

  const [raced] = await db
    .select({ id: accountNotifications.id, readAt: accountNotifications.readAt })
    .from(accountNotifications)
    .where(
      and(
        eq(accountNotifications.id, notificationId),
        eq(accountNotifications.accountId, accountId),
      ),
    );
  if (!raced || raced.readAt === null) return { ok: false, reason: "not_found" };
  return { ok: true, output: { id: raced.id, readAt: raced.readAt } };
}
