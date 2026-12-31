import { and, eq, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import {
  MAX_MEMBERS_PER_WORKSPACE,
  type WorkspaceInviteRole,
  type WorkspaceMemberVia,
} from "../contract.ts";
import type { admissionProof } from "./lark-admission.ts";
import type { AdmitMemberResult } from "./member-admission-types.ts";
import { workspaceMemberEvents, workspaceMemberships, workspaces } from "./schema.ts";
import { findWorkspace, type WorkspacesDatabase } from "./workspace-queries.ts";

// The single atomic D1 batch every admission path runs: insert the membership, append the `joined`
// event, bump the roster version, and diagnose a refusal.

export interface AdmissionBatchParams {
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
  readonly proof: ReturnType<typeof admissionProof> | undefined;
  readonly membershipGuard: SQL<boolean>;
  readonly eventExtraWhere?: SQL | undefined;
  readonly claim?: {
    readonly statement: BatchItem<"sqlite">;
    readonly raceReason: "invitation_race" | "access_request_race";
  };
  readonly notification?: BatchItem<"sqlite">;
}

export async function runAdmissionBatch(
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
    proof,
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
          verifiedAt: (proof?.verifiedAt(now) ?? sql`null`).as("verified_at"),
          verificationDeadline: sql`null`.as("verification_deadline"),
          paused: sql`0`.as("paused"),
          joinedAt: sql`${now}`.as("joined_at"),
          invitedBy: sql`${invitedBy}`.as("invited_by"),
          via: sql`${via}`.as("via"),
        })
        .from(sql`(select 1)`)
        .where(
          and(
            membershipGuard,
            proof?.allowed,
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
      verified: sql<number>`${proof?.allowed ?? sql`true`}`,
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
    if (!state.verified) return { ok: false, reason: "lark_verification_required" };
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
  if (!state.verified) return { ok: false, reason: "lark_verification_required" };
  return { ok: false, reason: "member_limit_reached" };
}
