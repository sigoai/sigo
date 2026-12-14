import { and, eq, isNull, sql } from "drizzle-orm";

import {
  workspaceColorSchema,
  type ApproveAccessRequestInput,
  type ApproveAccessRequestOutput,
  type DeclineAccessRequestInput,
  type DeclineAccessRequestOutput,
  type WorkspaceInviteRole,
} from "../contract.ts";
import { serializeAccessRequestDecisionPayload } from "../domain/account-notification-payload.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import {
  checkApproveAccess,
  type AccessRequestStoreDeps,
  type AccessRequestStoreRefusal,
} from "./access-request-shared.ts";
import { admitMember } from "./member-admission.ts";
import type { MemberProfiles } from "./member-store.ts";
import {
  accountNotifications,
  workspaceAccessRequests,
  workspaceMemberships,
  workspaces,
} from "./schema.ts";
import type { WorkspacesDatabase, WriteContext } from "./workspace-queries.ts";

// Approving and declining Access requests: admission via `request`, decided-state idempotence, and
// the declined notification.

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
