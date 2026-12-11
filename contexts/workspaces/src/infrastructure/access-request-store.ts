import { and, desc, eq, gt, isNull, sql, type SQL } from "drizzle-orm";

import type { WorkspaceEntitlement } from "../application/workspace-entitlement.ts";
import {
  ACCESS_REQUEST_COOLDOWN_MS,
  workspaceColorSchema,
  workspaceRoleSchema,
  type AccessRequestStatusOutput,
  type AccessRequestTarget,
  type ApproveAccessRequestInput,
  type ApproveAccessRequestOutput,
  type CreateAccessRequestInput,
  type CreateAccessRequestOutput,
  type DeclineAccessRequestInput,
  type DeclineAccessRequestOutput,
  type WorkspaceAccessRequest,
  type WorkspaceInviteRole,
  type WorkspaceRole,
} from "../contract.ts";
import { serializeAccessRequestDecisionPayload } from "../domain/account-notification-payload.ts";
import { hashInvitationToken } from "../domain/invitation-token.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import { roleCanInvite } from "../domain/workspace-roles.ts";
import { admitMember } from "./member-admission.ts";
import type { MemberProfiles } from "./member-store.ts";
import {
  accountNotifications,
  workspaceAccessRequests,
  workspaceInvitations,
  workspaceInviteLinks,
  workspaceMemberships,
  workspaces,
} from "./schema.ts";
import type { WorkspacesDatabase, WriteContext } from "./workspace-queries.ts";

// D1 reads and writes for non-member Workspace Access requests (ADR-0052, SIGO-589).
// Requests are created by resource reference without disclosing Workspace or item names, rate-limited to one request
// per Account per Workspace per 24 hours, and approved/declined atomically by anyone who may invite.

export interface AccessRequestStoreDeps {
  readonly memberProfiles: MemberProfiles;
  readonly entitlement: WorkspaceEntitlement;
  readonly accountNotDeleting: (accountId: string) => SQL<boolean>;
}

export type AccessRequestStoreRefusal = {
  readonly ok: false;
  readonly reason:
    | "not_found"
    | "owner_only"
    | "guest_read_only"
    | "already_member"
    | "member_limit_reached"
    | "join_limit_reached"
    | "access_request_rate_limited"
    | "access_request_already_pending"
    | "access_request_already_decided"
    | "account_deleting";
};

interface ApproverWorkspaceAccess {
  readonly role: WorkspaceRole;
  readonly workspaceName: string;
  readonly workspaceColor: string;
}

/** Verifies the Account belongs to a live Workspace and has permission to approve/decline Access requests. */
async function checkApproveAccess(
  db: WorkspacesDatabase,
  accountId: string,
  workspaceId: string,
): Promise<
  { readonly ok: true; readonly access: ApproverWorkspaceAccess } | AccessRequestStoreRefusal
> {
  const [row] = await db
    .select({
      role: workspaceMemberships.role,
      membersCanInvite: workspaces.membersCanInvite,
      workspaceName: workspaces.name,
      workspaceColor: workspaces.color,
    })
    .from(workspaces)
    .innerJoin(
      workspaceMemberships,
      and(
        eq(workspaceMemberships.workspaceId, workspaces.id),
        eq(workspaceMemberships.accountId, accountId),
      ),
    )
    .where(and(eq(workspaces.id, workspaceId), isNull(workspaces.deletedAt)));
  if (!row) return { ok: false, reason: "not_found" };
  const role = workspaceRoleSchema.parse(row.role);
  if (role === "guest") return { ok: false, reason: "guest_read_only" };
  if (!roleCanInvite(role, row.membersCanInvite)) return { ok: false, reason: "owner_only" };
  return {
    ok: true,
    access: { role, workspaceName: row.workspaceName, workspaceColor: row.workspaceColor },
  };
}

/**
 * Resolves a resource reference (`workspace`, `task`, `page`, `design`, expired/revoked `invitation`, or disabled/expired
 * `inviteLink` token) to a live Workspace id without returning any Workspace metadata.
 */
async function resolveTargetWorkspaceId(
  db: WorkspacesDatabase,
  target: AccessRequestTarget,
): Promise<string | undefined> {
  if (target.kind === "invitation") {
    const tokenHash = await hashInvitationToken(target.token);
    const [row] = await db
      .select({ workspaceId: workspaces.id })
      .from(workspaceInvitations)
      .innerJoin(workspaces, eq(workspaces.id, workspaceInvitations.workspaceId))
      .where(and(eq(workspaceInvitations.tokenHash, tokenHash), isNull(workspaces.deletedAt)));
    return row?.workspaceId;
  }
  if (target.kind === "inviteLink") {
    const tokenHash = await hashInvitationToken(target.token);
    const [row] = await db
      .select({ workspaceId: workspaces.id })
      .from(workspaceInviteLinks)
      .innerJoin(workspaces, eq(workspaces.id, workspaceInviteLinks.workspaceId))
      .where(and(eq(workspaceInviteLinks.tokenHash, tokenHash), isNull(workspaces.deletedAt)));
    return row?.workspaceId;
  }
  const [row] = await db
    .select({ workspaceId: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.id, target.workspaceId), isNull(workspaces.deletedAt)));
  return row?.workspaceId;
}

/**
 * Creates a pending Access request for a non-member referencing a Workspace resource.
 * Enforces: already-member check, 24-hour per-Account per-Workspace cooldown, and at most one pending request per Workspace.
 * Output intentionally excludes Workspace name, key, color, and item name.
 */
export async function createAccessRequest(
  db: WorkspacesDatabase,
  write: WriteContext,
  input: CreateAccessRequestInput,
): Promise<
  { readonly ok: true; readonly output: CreateAccessRequestOutput } | AccessRequestStoreRefusal
> {
  const workspaceId = await resolveTargetWorkspaceId(db, input.target);
  if (!workspaceId) return { ok: false, reason: "not_found" };

  const [existingMembership] = await db
    .select({ accountId: workspaceMemberships.accountId })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, write.accountId),
      ),
    );
  if (existingMembership) return { ok: false, reason: "already_member" };

  const cooldownSince = write.now - ACCESS_REQUEST_COOLDOWN_MS;
  const [recentRequest] = await db
    .select({ id: workspaceAccessRequests.id })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.accountId, write.accountId),
        eq(workspaceAccessRequests.workspaceId, workspaceId),
        gt(workspaceAccessRequests.createdAt, cooldownSince),
      ),
    )
    .limit(1);
  if (recentRequest) return { ok: false, reason: "access_request_rate_limited" };

  const [existingPending] = await db
    .select({ id: workspaceAccessRequests.id })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.workspaceId, workspaceId),
        eq(workspaceAccessRequests.accountId, write.accountId),
        eq(workspaceAccessRequests.status, "pending"),
      ),
    )
    .limit(1);
  if (existingPending) return { ok: false, reason: "access_request_already_pending" };

  const requestId = uuidv7(write.now);
  const note = input.message && input.message.length > 0 ? input.message : null;

  const workspaceLive = sql<boolean>`exists (select 1 from ${workspaces} where ${workspaces.id} = ${workspaceId} and ${workspaces.deletedAt} is null)`;
  const notMember = sql<boolean>`not exists (select 1 from ${workspaceMemberships} where ${workspaceMemberships.workspaceId} = ${workspaceId} and ${workspaceMemberships.accountId} = ${write.accountId})`;
  const outsideCooldown = sql<boolean>`not exists (select 1 from ${workspaceAccessRequests} where ${workspaceAccessRequests.accountId} = ${write.accountId} and ${workspaceAccessRequests.workspaceId} = ${workspaceId} and ${workspaceAccessRequests.createdAt} > ${cooldownSince})`;
  const noPending = sql<boolean>`not exists (select 1 from ${workspaceAccessRequests} where ${workspaceAccessRequests.workspaceId} = ${workspaceId} and ${workspaceAccessRequests.accountId} = ${write.accountId} and ${workspaceAccessRequests.status} = 'pending')`;

  const [inserted] = await db
    .insert(workspaceAccessRequests)
    .select(
      db
        .select({
          id: sql`${requestId}`.as("id"),
          workspaceId: sql`${workspaceId}`.as("workspace_id"),
          accountId: sql`${write.accountId}`.as("account_id"),
          message: sql`${note}`.as("message"),
          status: sql`'pending'`.as("status"),
          decidedBy: sql`null`.as("decided_by"),
          decidedAt: sql`null`.as("decided_at"),
          createdAt: sql`${write.now}`.as("created_at"),
        })
        .from(sql`(select 1)`)
        .where(and(workspaceLive, notMember, outsideCooldown, noPending, write.accountNotDeleting)),
    )
    .returning({ id: workspaceAccessRequests.id, createdAt: workspaceAccessRequests.createdAt });

  if (inserted) {
    return {
      ok: true,
      output: { id: inserted.id, status: "pending", createdAt: inserted.createdAt },
    };
  }

  // Re-diagnose the race cleanly.
  const [racedMember] = await db
    .select({ accountId: workspaceMemberships.accountId })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, write.accountId),
      ),
    );
  if (racedMember) return { ok: false, reason: "already_member" };

  const [racedRecent] = await db
    .select({ id: workspaceAccessRequests.id })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.accountId, write.accountId),
        eq(workspaceAccessRequests.workspaceId, workspaceId),
        gt(workspaceAccessRequests.createdAt, cooldownSince),
      ),
    )
    .limit(1);
  if (racedRecent) return { ok: false, reason: "access_request_rate_limited" };

  const [racedPending] = await db
    .select({ id: workspaceAccessRequests.id })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.workspaceId, workspaceId),
        eq(workspaceAccessRequests.accountId, write.accountId),
        eq(workspaceAccessRequests.status, "pending"),
      ),
    )
    .limit(1);
  if (racedPending) return { ok: false, reason: "access_request_already_pending" };

  const [stillLive] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), isNull(workspaces.deletedAt)));
  if (!stillLive) return { ok: false, reason: "not_found" };

  return { ok: false, reason: "account_deleting" };
}

/**
 * Returns whether the caller already has a pending Access request (or active membership) for `target`.
 * Never discloses whether an unknown/deleted Workspace exists.
 */
export async function readAccessRequestStatus(
  db: WorkspacesDatabase,
  accountId: string,
  target: AccessRequestTarget,
): Promise<AccessRequestStatusOutput> {
  const workspaceId = await resolveTargetWorkspaceId(db, target);
  if (!workspaceId) return { status: "none" };

  const [member] = await db
    .select({ accountId: workspaceMemberships.accountId })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, accountId),
      ),
    );
  if (member) return { status: "alreadyMember", workspaceId };

  const [pending] = await db
    .select({ id: workspaceAccessRequests.id, createdAt: workspaceAccessRequests.createdAt })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.workspaceId, workspaceId),
        eq(workspaceAccessRequests.accountId, accountId),
        eq(workspaceAccessRequests.status, "pending"),
      ),
    );
  if (pending) return { status: "pending", id: pending.id, createdAt: pending.createdAt };
  return { status: "none" };
}

/**
 * Withdraws the caller's own pending Access request. Idempotent if already withdrawn; refuses with
 * `not_found` for foreign/unknown requests and `access_request_already_decided` once approved or declined.
 */
export async function withdrawAccessRequest(
  db: WorkspacesDatabase,
  write: WriteContext,
  requestId: string,
): Promise<{ readonly ok: true; readonly withdrawn: true } | AccessRequestStoreRefusal> {
  const [row] = await db
    .select({
      id: workspaceAccessRequests.id,
      status: workspaceAccessRequests.status,
    })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.id, requestId),
        eq(workspaceAccessRequests.accountId, write.accountId),
      ),
    );
  if (!row) return { ok: false, reason: "not_found" };
  if (row.status === "withdrawn") return { ok: true, withdrawn: true };
  if (row.status !== "pending") return { ok: false, reason: "access_request_already_decided" };

  const [updated] = await db
    .update(workspaceAccessRequests)
    .set({ status: "withdrawn", decidedAt: write.now })
    .where(
      and(
        eq(workspaceAccessRequests.id, requestId),
        eq(workspaceAccessRequests.accountId, write.accountId),
        eq(workspaceAccessRequests.status, "pending"),
        write.accountNotDeleting,
      ),
    )
    .returning({ id: workspaceAccessRequests.id });

  if (updated) return { ok: true, withdrawn: true };

  const [raced] = await db
    .select({ status: workspaceAccessRequests.status })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.id, requestId),
        eq(workspaceAccessRequests.accountId, write.accountId),
      ),
    );
  if (!raced) return { ok: false, reason: "not_found" };
  if (raced.status === "withdrawn") return { ok: true, withdrawn: true };
  if (raced.status !== "pending") return { ok: false, reason: "access_request_already_decided" };
  return { ok: false, reason: "account_deleting" };
}

/** Lists pending Access requests for a Workspace, newest first (requires invite permission). */
export async function listPendingAccessRequests(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
  workspaceId: string,
): Promise<
  { readonly ok: true; readonly requests: WorkspaceAccessRequest[] } | AccessRequestStoreRefusal
> {
  const access = await checkApproveAccess(db, accountId, workspaceId);
  if (!access.ok) return access;

  const rows = await db
    .select({
      id: workspaceAccessRequests.id,
      workspaceId: workspaceAccessRequests.workspaceId,
      accountId: workspaceAccessRequests.accountId,
      message: workspaceAccessRequests.message,
      createdAt: workspaceAccessRequests.createdAt,
    })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.workspaceId, workspaceId),
        eq(workspaceAccessRequests.status, "pending"),
      ),
    )
    .orderBy(desc(workspaceAccessRequests.createdAt), desc(workspaceAccessRequests.id));

  if (rows.length === 0) return { ok: true, requests: [] };

  const requesterProfiles = await profiles([...new Set(rows.map((row) => row.accountId))]);
  const profileMap = new Map(requesterProfiles.map((profile) => [profile.id, profile]));

  return {
    ok: true,
    requests: rows.map((row) => {
      const profile = profileMap.get(row.accountId);
      return {
        id: row.id,
        workspaceId: row.workspaceId,
        accountId: row.accountId,
        requesterName: profile?.name ?? "Unknown user",
        requesterEmail: profile?.email ?? "",
        message: row.message,
        createdAt: row.createdAt,
      };
    }),
  };
}

/**
 * Approves a pending Access request and admits the requester via `admitMember` (`via = "request"`).
 * Atomic under concurrent approvals: only one approver wins; another concurrent approver receives
 * `access_request_already_decided`, while a repeat call by the same approver is idempotent.
 */
export async function approveAccessRequest(
  db: WorkspacesDatabase,
  deps: AccessRequestStoreDeps,
  write: WriteContext,
  input: ApproveAccessRequestInput,
): Promise<
  { readonly ok: true; readonly output: ApproveAccessRequestOutput } | AccessRequestStoreRefusal
> {
  const access = await checkApproveAccess(db, write.accountId, input.id);
  if (!access.ok) return access;

  const [row] = await db
    .select({
      id: workspaceAccessRequests.id,
      workspaceId: workspaceAccessRequests.workspaceId,
      accountId: workspaceAccessRequests.accountId,
      status: workspaceAccessRequests.status,
      decidedBy: workspaceAccessRequests.decidedBy,
    })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.id, input.requestId),
        eq(workspaceAccessRequests.workspaceId, input.id),
      ),
    );
  if (!row) return { ok: false, reason: "not_found" };

  const requestedRole: WorkspaceInviteRole = input.role ?? "member";
  if (row.status !== "pending") {
    return classifyDecidedApproval(db, row, write.accountId, requestedRole);
  }

  const [approverProfile] = await deps.memberProfiles([write.accountId]);
  const approverName = approverProfile?.name ?? "Someone";
  const bothAccountsNotDeleting = sql<boolean>`(${write.accountNotDeleting}) and (${deps.accountNotDeleting(row.accountId)})`;

  const admitted = await admitMember(db, {
    workspaceId: input.id,
    accountId: row.accountId,
    role: requestedRole,
    via: "request",
    invitedBy: write.accountId,
    now: write.now,
    accountNotDeleting: bothAccountsNotDeleting,
    entitlement: deps.entitlement,
    claimAccessRequest: {
      id: row.id,
      approverAccountId: write.accountId,
      approverName,
    },
  });

  if (admitted.ok) {
    const actualRole: WorkspaceInviteRole =
      admitted.workspace.role === "guest" ? "guest" : "member";
    return {
      ok: true,
      output: {
        id: row.id,
        status: "approved",
        role: actualRole,
        alreadyDecided: false,
      },
    };
  }

  if (admitted.reason !== "access_request_race") {
    if (admitted.reason === "invitation_race") {
      return { ok: false, reason: "access_request_already_decided" };
    }
    return { ok: false, reason: admitted.reason };
  }

  const [raced] = await db
    .select({
      id: workspaceAccessRequests.id,
      workspaceId: workspaceAccessRequests.workspaceId,
      accountId: workspaceAccessRequests.accountId,
      status: workspaceAccessRequests.status,
      decidedBy: workspaceAccessRequests.decidedBy,
    })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.id, input.requestId),
        eq(workspaceAccessRequests.workspaceId, input.id),
      ),
    );
  if (!raced) return { ok: false, reason: "not_found" };
  return classifyDecidedApproval(db, raced, write.accountId, requestedRole);
}

async function classifyDecidedApproval(
  db: WorkspacesDatabase,
  row: {
    readonly id: string;
    readonly workspaceId: string;
    readonly accountId: string;
    readonly status: string;
    readonly decidedBy: string | null;
  },
  callerAccountId: string,
  fallbackRole: WorkspaceInviteRole,
): Promise<
  { readonly ok: true; readonly output: ApproveAccessRequestOutput } | AccessRequestStoreRefusal
> {
  if (row.status === "approved" && row.decidedBy === callerAccountId) {
    const [membership] = await db
      .select({ role: workspaceMemberships.role })
      .from(workspaceMemberships)
      .where(
        and(
          eq(workspaceMemberships.workspaceId, row.workspaceId),
          eq(workspaceMemberships.accountId, row.accountId),
        ),
      );
    const role: WorkspaceInviteRole =
      membership?.role === "guest"
        ? "guest"
        : membership?.role === "member"
          ? "member"
          : fallbackRole;
    return {
      ok: true,
      output: { id: row.id, status: "approved", role, alreadyDecided: true },
    };
  }
  return { ok: false, reason: "access_request_already_decided" };
}

/**
 * Declines a pending Access request and writes an `access_request_declined` Done notification to the requester.
 * Atomic: only one decision lands; a repeat decline by the same actor is idempotent without duplicating notifications.
 */
export async function declineAccessRequest(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  write: WriteContext,
  input: DeclineAccessRequestInput,
): Promise<
  { readonly ok: true; readonly output: DeclineAccessRequestOutput } | AccessRequestStoreRefusal
> {
  const access = await checkApproveAccess(db, write.accountId, input.id);
  if (!access.ok) return access;

  const [row] = await db
    .select({
      id: workspaceAccessRequests.id,
      workspaceId: workspaceAccessRequests.workspaceId,
      accountId: workspaceAccessRequests.accountId,
      status: workspaceAccessRequests.status,
      decidedBy: workspaceAccessRequests.decidedBy,
    })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.id, input.requestId),
        eq(workspaceAccessRequests.workspaceId, input.id),
      ),
    );
  if (!row) return { ok: false, reason: "not_found" };

  if (row.status !== "pending") {
    if (row.status === "declined" && row.decidedBy === write.accountId) {
      return { ok: true, output: { id: row.id, status: "declined" } };
    }
    return { ok: false, reason: "access_request_already_decided" };
  }

  const [actorProfile] = await profiles([write.accountId]);
  const actorName = actorProfile?.name ?? "Someone";

  const workspaceLive = sql<boolean>`exists (select 1 from ${workspaces} where ${workspaces.id} = ${input.id} and ${workspaces.deletedAt} is null)`;
  const claimDecline = db
    .update(workspaceAccessRequests)
    .set({ status: "declined", decidedBy: write.accountId, decidedAt: write.now })
    .where(
      and(
        eq(workspaceAccessRequests.id, row.id),
        eq(workspaceAccessRequests.workspaceId, input.id),
        eq(workspaceAccessRequests.status, "pending"),
        workspaceLive,
        write.accountNotDeleting,
      ),
    )
    .returning({ id: workspaceAccessRequests.id });

  const claimed = sql<boolean>`exists (select 1 from ${workspaceAccessRequests} where ${workspaceAccessRequests.id} = ${row.id} and ${workspaceAccessRequests.status} = 'declined' and ${workspaceAccessRequests.decidedBy} = ${write.accountId} and ${workspaceAccessRequests.decidedAt} = ${write.now})`;

  const insertNotification = db.insert(accountNotifications).select(
    db
      .select({
        id: sql`${uuidv7(write.now)}`.as("id"),
        accountId: sql`${row.accountId}`.as("account_id"),
        kind: sql`'access_request_declined'`.as("kind"),
        payload: sql`${serializeAccessRequestDecisionPayload({
          workspaceId: input.id,
          workspaceName: access.access.workspaceName,
          workspaceColor: workspaceColorSchema.parse(access.access.workspaceColor),
          actorAccountId: write.accountId,
          actorName,
        })}`.as("payload"),
        readAt: sql`null`.as("read_at"),
        createdAt: sql`${write.now}`.as("created_at"),
      })
      .from(sql`(select 1)`)
      .where(claimed),
  );

  const [claimedRows] = await db.batch([claimDecline, insertNotification]);
  if (claimedRows.length > 0) {
    return { ok: true, output: { id: row.id, status: "declined" } };
  }

  const [raced] = await db
    .select({
      status: workspaceAccessRequests.status,
      decidedBy: workspaceAccessRequests.decidedBy,
    })
    .from(workspaceAccessRequests)
    .where(
      and(
        eq(workspaceAccessRequests.id, input.requestId),
        eq(workspaceAccessRequests.workspaceId, input.id),
      ),
    );
  if (!raced) return { ok: false, reason: "not_found" };
  if (raced.status === "declined" && raced.decidedBy === write.accountId) {
    return { ok: true, output: { id: row.id, status: "declined" } };
  }
  if (raced.status !== "pending") return { ok: false, reason: "access_request_already_decided" };

  const [stillLive] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.id, input.id), isNull(workspaces.deletedAt)));
  if (!stillLive) return { ok: false, reason: "not_found" };

  return { ok: false, reason: "account_deleting" };
}
