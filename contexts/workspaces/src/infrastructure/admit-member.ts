import { and, eq, isNull, sql } from "drizzle-orm";

import { MAX_MEMBERS_PER_WORKSPACE, workspaceColorSchema } from "../contract.ts";
import {
  serializeAccessRequestDecisionPayload,
  serializeInvitationAcceptedPayload,
} from "../domain/account-notification-payload.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import { runAdmissionBatch } from "./admission-batch.ts";
import { admissionProof, automaticJoin } from "./lark-admission.ts";
import type { AdmitMemberInput, AdmitMemberResult } from "./member-admission-types.ts";
import { checkCanJoinWorkspace } from "./member-quotas.ts";
import {
  accountNotifications,
  workspaceAccessRequests,
  workspaceInvitations,
  workspaceMemberEvents,
  workspaceMemberships,
  workspaces,
} from "./schema.ts";
import { findWorkspace, type WorkspacesDatabase } from "./workspace-queries.ts";

// The shared admission operation (ADR-0052): every join path converges here so idempotency, the
// per-person join quota check, the 200-member abuse cap, and the append-only `joined` event live in
// one place.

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
  const proof = role === "member" ? admissionProof(db, workspaceId, accountId) : undefined;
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
          proof?.allowed,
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
      proof,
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
          proof?.allowed,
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
      proof,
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
    membershipGuard:
      via === "lark"
        ? sql`(${workspaceLive} and ${automaticJoin(workspaceId, accountId)})`
        : workspaceLive,
    proof,
    ...(invitationNotification && { notification: invitationNotification }),
  });
}
