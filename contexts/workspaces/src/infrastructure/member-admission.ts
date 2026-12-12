import { and, asc, count, eq, isNull, ne, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import type { WorkspaceEntitlement } from "../application/workspace-entitlement.ts";
import {
  MAX_MEMBERS_PER_WORKSPACE,
  MAX_WORKSPACES_PER_OWNER,
  workspaceColorSchema,
  type Workspace,
  type WorkspaceInviteRole,
  type WorkspaceMemberVia,
} from "../contract.ts";
import {
  serializeAccessRequestDecisionPayload,
  serializeInvitationAcceptedPayload,
} from "../domain/account-notification-payload.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import {
  accountNotifications,
  workspaceAccessRequests,
  workspaceInvitations,
  workspaceMemberEvents,
  workspaceMemberships,
  workspaces,
} from "./schema.ts";
import { findWorkspace, type WorkspacesDatabase } from "./workspace-queries.ts";

// Shared member admission operation (ADR-0052): every join path (email invitation, Invite link, Access request,
// transfer) converges here so idempotency, the per-person join quota check, the 200-member abuse cap, and the
// append-only `joined` membership event live in one place.

export interface AdmitMemberInput {
  readonly workspaceId: string;
  readonly accountId: string;
  readonly role: WorkspaceInviteRole;
  readonly via: Exclude<WorkspaceMemberVia, "created">;
  readonly invitedBy: string | null;
  readonly now: number;
  readonly accountNotDeleting: SQL<boolean>;
  readonly entitlement: WorkspaceEntitlement;
  /** Optional pending invitation id to mark accepted in the same atomic D1 batch. */
  readonly claimInvitationId?: string;
  /** Optional pending Access request to approve in the same atomic D1 batch. */
  readonly claimAccessRequest?: {
    readonly id: string;
    readonly approverAccountId: string;
    readonly approverName: string;
  };
  /** Optional display name snapshot of the joining Account for informational inviter notifications. */
  readonly memberName?: string | undefined;
}

export type AdmitMemberResult =
  | { readonly ok: true; readonly workspace: Workspace; readonly alreadyMember: boolean }
  | {
      readonly ok: false;
      readonly reason:
        | "not_found"
        | "member_limit_reached"
        | "join_limit_reached"
        | "invitation_race"
        | "access_request_race"
        | "account_deleting";
    };

/** Counts live (not deleted) Workspaces owned by `accountId` (ADR-0052). */
export async function countOwnedWorkspaces(
  db: WorkspacesDatabase,
  accountId: string,
): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(workspaces)
    .where(and(eq(workspaces.ownerAccountId, accountId), isNull(workspaces.deletedAt)));
  return row?.value ?? 0;
}

/**
 * Checks whether `entitlement` allows `accountId` to own another live Workspace (creating, restoring, or accepting an
 * ownership transfer). Enforces the operational cap (`MAX_WORKSPACES_PER_OWNER`) alongside `entitlement.canOwnWorkspace`.
 */
export async function checkCanOwnWorkspace(
  db: WorkspacesDatabase,
  entitlement: WorkspaceEntitlement,
  accountId: string,
  ownedCount?: number,
): Promise<boolean> {
  const countOwned = ownedCount ?? (await countOwnedWorkspaces(db, accountId));
  if (countOwned >= MAX_WORKSPACES_PER_OWNER) return false;
  if (!entitlement.canOwnWorkspace) return true;
  return entitlement.canOwnWorkspace(accountId, countOwned);
}

/**
 * Counts live Workspaces the Account has joined as a `member` that it does not own (ADR-0052).
 * Owned Workspaces use a separate quota, and Guest memberships are never limited.
 */
export async function countJoinedMemberWorkspaces(
  db: WorkspacesDatabase,
  accountId: string,
): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(workspaceMemberships)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMemberships.workspaceId))
    .where(
      and(
        eq(workspaceMemberships.accountId, accountId),
        eq(workspaceMemberships.role, "member"),
        ne(workspaces.ownerAccountId, accountId),
        isNull(workspaces.deletedAt),
      ),
    );
  return row?.value ?? 0;
}

/**
 * Name of the oldest live Workspace `accountId` has joined as a non-owned `member`, for `/join` upgrade copy
 * (`You're already a member of <Workspace>. On Free, you can join one other Workspace as a Member.`).
 */
export async function findJoinedMemberWorkspaceName(
  db: WorkspacesDatabase,
  accountId: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ name: workspaces.name })
    .from(workspaceMemberships)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMemberships.workspaceId))
    .where(
      and(
        eq(workspaceMemberships.accountId, accountId),
        eq(workspaceMemberships.role, "member"),
        ne(workspaces.ownerAccountId, accountId),
        isNull(workspaces.deletedAt),
      ),
    )
    .orderBy(asc(workspaceMemberships.joinedAt), asc(workspaces.id))
    .limit(1);
  return row?.name;
}

/** Checks whether `entitlement` allows `accountId` to join a Workspace as `role`. Guests are always allowed. */
export async function checkCanJoinWorkspace(
  db: WorkspacesDatabase,
  entitlement: WorkspaceEntitlement,
  accountId: string,
  role: WorkspaceInviteRole,
): Promise<boolean> {
  if (role === "guest" || !entitlement.canJoin) return true;
  const joinedCount = await countJoinedMemberWorkspaces(db, accountId);
  return entitlement.canJoin(accountId, role, joinedCount);
}

/**
 * Admits `accountId` into `workspaceId` with `role` and records a `joined` event in `workspace_member_events`.
 * Idempotent when `accountId` is already an active member (existing role is preserved and no duplicate event is written).
 * When `claimInvitationId` is set, marking that pending invitation accepted runs in the same D1 batch so a concurrent
 * acceptance by another Account cannot admit both people.
 */
export async function admitMember(
  db: WorkspacesDatabase,
  input: AdmitMemberInput,
): Promise<AdmitMemberResult> {
  const {
    workspaceId,
    accountId,
    role,
    via,
    invitedBy,
    now,
    accountNotDeleting,
    entitlement,
    claimInvitationId,
    claimAccessRequest,
    memberName,
  } = input;

  const [liveWorkspace] = await db
    .select({ id: workspaces.id, name: workspaces.name, color: workspaces.color })
    .from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), isNull(workspaces.deletedAt)));
  if (!liveWorkspace) return { ok: false, reason: "not_found" };

  const existing = await findWorkspace(db, accountId, workspaceId);
  if (existing) {
    if (claimInvitationId) {
      await db
        .update(workspaceInvitations)
        .set({ status: "accepted", respondedAt: now, acceptedBy: accountId })
        .where(
          and(
            eq(workspaceInvitations.id, claimInvitationId),
            eq(workspaceInvitations.workspaceId, workspaceId),
            eq(workspaceInvitations.status, "pending"),
            sql`${workspaceInvitations.expiresAt} > ${now}`,
            accountNotDeleting,
          ),
        );
    }
    if (claimAccessRequest) {
      const claimed = await db
        .update(workspaceAccessRequests)
        .set({
          status: "approved",
          decidedBy: claimAccessRequest.approverAccountId,
          decidedAt: now,
        })
        .where(
          and(
            eq(workspaceAccessRequests.id, claimAccessRequest.id),
            eq(workspaceAccessRequests.workspaceId, workspaceId),
            eq(workspaceAccessRequests.status, "pending"),
            accountNotDeleting,
          ),
        )
        .returning({ id: workspaceAccessRequests.id });
      if (claimed.length === 0) return { ok: false, reason: "access_request_race" };
    }
    return { ok: true, workspace: existing, alreadyMember: true };
  }

  if (!(await checkCanJoinWorkspace(db, entitlement, accountId, role))) {
    return { ok: false, reason: "join_limit_reached" };
  }

  const currentMembers = sql<number>`(select count(*) from ${workspaceMemberships} where ${workspaceMemberships.workspaceId} = ${workspaceId})`;
  const isMember = sql<boolean>`exists (select 1 from ${workspaceMemberships} where ${workspaceMemberships.workspaceId} = ${workspaceId} and ${workspaceMemberships.accountId} = ${accountId})`;
  const workspaceLive = sql<boolean>`exists (select 1 from ${workspaces} where ${workspaces.id} = ${workspaceId} and ${workspaces.deletedAt} is null)`;
  const capacityOrMember = sql<boolean>`(${currentMembers} < ${MAX_MEMBERS_PER_WORKSPACE} or ${isMember})`;

  const eventId = uuidv7(now);
  const invitationNotification =
    via === "invitation" && invitedBy !== null && invitedBy !== accountId
      ? db.insert(accountNotifications).select(
          db
            .select({
              id: sql`${uuidv7(now)}`.as("id"),
              accountId: sql`${invitedBy}`.as("account_id"),
              kind: sql`'invitation_accepted'`.as("kind"),
              payload: sql`${serializeInvitationAcceptedPayload({
                workspaceId,
                workspaceName: liveWorkspace.name,
                workspaceColor: workspaceColorSchema.parse(liveWorkspace.color),
                actorAccountId: accountId,
                actorName: memberName ?? "Someone",
              })}`.as("payload"),
              readAt: sql`null`.as("read_at"),
              createdAt: workspaceMemberships.joinedAt,
            })
            .from(workspaceMemberships)
            .where(
              and(
                eq(workspaceMemberships.workspaceId, workspaceId),
                eq(workspaceMemberships.accountId, accountId),
                eq(workspaceMemberships.joinedAt, now),
                eq(workspaceMemberships.via, via),
              ),
            ),
        )
      : undefined;

  if (claimInvitationId) {
    const claimInvitation = db
      .update(workspaceInvitations)
      .set({ status: "accepted", respondedAt: now, acceptedBy: accountId })
      .where(
        and(
          eq(workspaceInvitations.id, claimInvitationId),
          eq(workspaceInvitations.workspaceId, workspaceId),
          eq(workspaceInvitations.status, "pending"),
          sql`${workspaceInvitations.expiresAt} > ${now}`,
          workspaceLive,
          capacityOrMember,
          accountNotDeleting,
        ),
      )
      .returning({ id: workspaceInvitations.id });

    const claimed = sql<boolean>`exists (select 1 from ${workspaceInvitations} where ${workspaceInvitations.id} = ${claimInvitationId} and ${workspaceInvitations.status} = 'accepted' and ${workspaceInvitations.acceptedBy} = ${accountId} and ${workspaceInvitations.respondedAt} = ${now})`;

    return runAdmissionBatch(db, {
      workspaceId,
      accountId,
      role,
      via,
      invitedBy,
      now,
      eventId,
      accountNotDeleting,
      currentMembers,
      isMember,
      workspaceLive,
      membershipGuard: claimed,
      claim: { statement: claimInvitation, raceReason: "invitation_race" },
      ...(invitationNotification && { notification: invitationNotification }),
    });
  }

  if (claimAccessRequest) {
    const claimRequest = db
      .update(workspaceAccessRequests)
      .set({
        status: "approved",
        decidedBy: claimAccessRequest.approverAccountId,
        decidedAt: now,
      })
      .where(
        and(
          eq(workspaceAccessRequests.id, claimAccessRequest.id),
          eq(workspaceAccessRequests.workspaceId, workspaceId),
          eq(workspaceAccessRequests.status, "pending"),
          workspaceLive,
          capacityOrMember,
          accountNotDeleting,
        ),
      )
      .returning({ id: workspaceAccessRequests.id });

    const claimed = sql<boolean>`exists (select 1 from ${workspaceAccessRequests} where ${workspaceAccessRequests.id} = ${claimAccessRequest.id} and ${workspaceAccessRequests.status} = 'approved' and ${workspaceAccessRequests.decidedBy} = ${claimAccessRequest.approverAccountId} and ${workspaceAccessRequests.decidedAt} = ${now})`;
    const eventNotYetRecorded = sql<boolean>`not exists (select 1 from ${workspaceMemberEvents} where ${workspaceMemberEvents.workspaceId} = ${workspaceId} and ${workspaceMemberEvents.subjectAccountId} = ${accountId} and ${workspaceMemberEvents.kind} = 'joined' and ${workspaceMemberEvents.via} = ${via} and ${workspaceMemberEvents.createdAt} = ${now})`;
    const approvalNotification = db.insert(accountNotifications).select(
      db
        .select({
          id: sql`${uuidv7(now)}`.as("id"),
          accountId: sql`${accountId}`.as("account_id"),
          kind: sql`'access_request_approved'`.as("kind"),
          payload: sql`${serializeAccessRequestDecisionPayload({
            workspaceId,
            workspaceName: liveWorkspace.name,
            workspaceColor: workspaceColorSchema.parse(liveWorkspace.color),
            actorAccountId: claimAccessRequest.approverAccountId,
            actorName: claimAccessRequest.approverName,
          })}`.as("payload"),
          readAt: sql`null`.as("read_at"),
          createdAt: workspaceMemberships.joinedAt,
        })
        .from(workspaceMemberships)
        .where(
          and(
            claimed,
            eq(workspaceMemberships.workspaceId, workspaceId),
            eq(workspaceMemberships.accountId, accountId),
            eq(workspaceMemberships.joinedAt, now),
            eq(workspaceMemberships.via, via),
          ),
        ),
    );

    return runAdmissionBatch(db, {
      workspaceId,
      accountId,
      role,
      via,
      invitedBy,
      now,
      eventId,
      accountNotDeleting,
      currentMembers,
      isMember,
      workspaceLive,
      membershipGuard: claimed,
      eventExtraWhere: and(claimed, eventNotYetRecorded),
      claim: { statement: claimRequest, raceReason: "access_request_race" },
      notification: approvalNotification,
    });
  }

  return runAdmissionBatch(db, {
    workspaceId,
    accountId,
    role,
    via,
    invitedBy,
    now,
    eventId,
    accountNotDeleting,
    currentMembers,
    isMember,
    workspaceLive,
    membershipGuard: workspaceLive,
    ...(invitationNotification && { notification: invitationNotification }),
  });
}

interface AdmissionBatchParams {
  readonly workspaceId: string;
  readonly accountId: string;
  readonly role: WorkspaceInviteRole;
  readonly via: Exclude<WorkspaceMemberVia, "created">;
  readonly invitedBy: string | null;
  readonly now: number;
  readonly eventId: string;
  readonly accountNotDeleting: SQL<boolean>;
  readonly currentMembers: SQL<number>;
  readonly isMember: SQL<boolean>;
  readonly workspaceLive: SQL<boolean>;
  readonly membershipGuard: SQL<boolean>;
  readonly eventExtraWhere?: SQL | undefined;
  readonly claim?: {
    readonly statement: BatchItem<"sqlite">;
    readonly raceReason: "invitation_race" | "access_request_race";
  };
  readonly notification?: BatchItem<"sqlite">;
}

async function runAdmissionBatch(
  db: WorkspacesDatabase,
  params: AdmissionBatchParams,
): Promise<AdmitMemberResult> {
  const {
    workspaceId,
    accountId,
    role,
    via,
    invitedBy,
    now,
    eventId,
    accountNotDeleting,
    currentMembers,
    isMember,
    workspaceLive,
    membershipGuard,
    eventExtraWhere,
    claim,
    notification,
  } = params;

  const insertMembership = db
    .insert(workspaceMemberships)
    .select(
      db
        .select({
          workspaceId: sql`${workspaceId}`.as("workspace_id"),
          accountId: sql`${accountId}`.as("account_id"),
          role: sql`${role}`.as("role"),
          joinedAt: sql`${now}`.as("joined_at"),
          invitedBy: sql`${invitedBy}`.as("invited_by"),
          via: sql`${via}`.as("via"),
        })
        .from(sql`(select 1)`)
        .where(
          and(
            membershipGuard,
            sql`not ${isMember}`,
            sql`${currentMembers} < ${MAX_MEMBERS_PER_WORKSPACE}`,
            accountNotDeleting,
          ),
        ),
    )
    .returning({ accountId: workspaceMemberships.accountId });

  const insertJoinedEvent = db.insert(workspaceMemberEvents).select(
    db
      .select({
        id: sql`${eventId}`.as("id"),
        workspaceId: workspaceMemberships.workspaceId,
        kind: sql`'joined'`.as("kind"),
        actorAccountId: sql`${invitedBy}`.as("actor_account_id"),
        subjectAccountId: workspaceMemberships.accountId,
        subjectEmail: sql`null`.as("subject_email"),
        role: workspaceMemberships.role,
        via: workspaceMemberships.via,
        createdAt: workspaceMemberships.joinedAt,
      })
      .from(workspaceMemberships)
      .where(
        and(
          eventExtraWhere,
          eq(workspaceMemberships.workspaceId, workspaceId),
          eq(workspaceMemberships.accountId, accountId),
          eq(workspaceMemberships.joinedAt, now),
          eq(workspaceMemberships.via, via),
        ),
      ),
  );

  const insertedNow = sql<boolean>`exists (select 1 from ${workspaceMemberships} where ${workspaceMemberships.workspaceId} = ${workspaceId} and ${workspaceMemberships.accountId} = ${accountId} and ${workspaceMemberships.joinedAt} = ${now} and ${workspaceMemberships.via} = ${via})`;
  const bumpRosterVersion = db
    .update(workspaces)
    .set({ rosterVersion: sql`${workspaces.rosterVersion} + 1` })
    .where(and(eq(workspaces.id, workspaceId), insertedNow));

  const diagnose = db
    .select({
      members: currentMembers,
      allowed: sql<number>`${accountNotDeleting}`,
      live: sql<number>`${workspaceLive}`,
    })
    .from(sql`(select 1)`);

  if (claim) {
    const [claimedRows, insertedRows, , , diagnosticRows] = notification
      ? await db.batch([
          claim.statement,
          insertMembership,
          insertJoinedEvent,
          bumpRosterVersion,
          diagnose,
          notification,
        ])
      : await db.batch([
          claim.statement,
          insertMembership,
          insertJoinedEvent,
          bumpRosterVersion,
          diagnose,
        ]);

    if (Array.isArray(claimedRows) && claimedRows.length > 0) {
      const workspace = await findWorkspace(db, accountId, workspaceId);
      if (workspace) return { ok: true, workspace, alreadyMember: insertedRows.length === 0 };
    }

    const [state] = diagnosticRows;
    if (!state?.live) return { ok: false, reason: "not_found" };
    if (!state.allowed) return { ok: false, reason: "account_deleting" };
    if ((state.members ?? 0) >= MAX_MEMBERS_PER_WORKSPACE) {
      return { ok: false, reason: "member_limit_reached" };
    }
    return { ok: false, reason: claim.raceReason };
  }

  const [insertedRows, , , diagnosticRows] = notification
    ? await db.batch([
        insertMembership,
        insertJoinedEvent,
        bumpRosterVersion,
        diagnose,
        notification,
      ])
    : await db.batch([insertMembership, insertJoinedEvent, bumpRosterVersion, diagnose]);

  const workspace = await findWorkspace(db, accountId, workspaceId);
  if (workspace) return { ok: true, workspace, alreadyMember: insertedRows.length === 0 };

  const [state] = diagnosticRows;
  if (!state?.live) return { ok: false, reason: "not_found" };
  if (!state.allowed) return { ok: false, reason: "account_deleting" };
  return { ok: false, reason: "member_limit_reached" };
}
