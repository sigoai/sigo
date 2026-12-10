import { and, desc, eq, gt, isNull, sql, type SQL } from "drizzle-orm";

import type { SpaceEntitlement } from "../application/space-entitlement.ts";
import {
  ACCESS_REQUEST_COOLDOWN_MS,
  spaceColorSchema,
  spaceRoleSchema,
  type AccessRequestStatusOutput,
  type AccessRequestTarget,
  type ApproveAccessRequestInput,
  type ApproveAccessRequestOutput,
  type CreateAccessRequestInput,
  type CreateAccessRequestOutput,
  type DeclineAccessRequestInput,
  type DeclineAccessRequestOutput,
  type SpaceAccessRequest,
  type SpaceInviteRole,
  type SpaceRole,
} from "../contract.ts";
import { serializeAccessRequestDecisionPayload } from "../domain/account-notification-payload.ts";
import { hashInvitationToken } from "../domain/invitation-token.ts";
import { roleCanInvite } from "../domain/space-roles.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import { admitMember } from "./member-admission.ts";
import type { MemberProfiles } from "./member-store.ts";
import {
  accountNotifications,
  spaceAccessRequests,
  spaceInvitations,
  spaceInviteLinks,
  spaceMemberships,
  spaces,
} from "./schema.ts";
import type { SpacesDatabase, WriteContext } from "./space-queries.ts";

// D1 reads and writes for non-member Space Access requests (ADR-0052, SIGO-589).
// Requests are created by resource reference without disclosing Space or item names, rate-limited to one request
// per Account per Space per 24 hours, and approved/declined atomically by anyone who may invite.

export interface AccessRequestStoreDeps {
  readonly memberProfiles: MemberProfiles;
  readonly entitlement: SpaceEntitlement;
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

interface ApproverSpaceAccess {
  readonly role: SpaceRole;
  readonly spaceName: string;
  readonly spaceColor: string;
}

/** Verifies the Account belongs to a live Space and has permission to approve/decline Access requests. */
async function checkApproveAccess(
  db: SpacesDatabase,
  accountId: string,
  spaceId: string,
): Promise<
  { readonly ok: true; readonly access: ApproverSpaceAccess } | AccessRequestStoreRefusal
> {
  const [row] = await db
    .select({
      role: spaceMemberships.role,
      membersCanInvite: spaces.membersCanInvite,
      spaceName: spaces.name,
      spaceColor: spaces.color,
    })
    .from(spaces)
    .innerJoin(
      spaceMemberships,
      and(eq(spaceMemberships.spaceId, spaces.id), eq(spaceMemberships.accountId, accountId)),
    )
    .where(and(eq(spaces.id, spaceId), isNull(spaces.deletedAt)));
  if (!row) return { ok: false, reason: "not_found" };
  const role = spaceRoleSchema.parse(row.role);
  if (role === "guest") return { ok: false, reason: "guest_read_only" };
  if (!roleCanInvite(role, row.membersCanInvite)) return { ok: false, reason: "owner_only" };
  return {
    ok: true,
    access: { role, spaceName: row.spaceName, spaceColor: row.spaceColor },
  };
}

/**
 * Resolves a resource reference (`space`, `task`, `page`, `design`, expired/revoked `invitation`, or disabled/expired
 * `inviteLink` token) to a live Space id without returning any Space metadata.
 */
async function resolveTargetSpaceId(
  db: SpacesDatabase,
  target: AccessRequestTarget,
): Promise<string | undefined> {
  if (target.kind === "invitation") {
    const tokenHash = await hashInvitationToken(target.token);
    const [row] = await db
      .select({ spaceId: spaces.id })
      .from(spaceInvitations)
      .innerJoin(spaces, eq(spaces.id, spaceInvitations.spaceId))
      .where(and(eq(spaceInvitations.tokenHash, tokenHash), isNull(spaces.deletedAt)));
    return row?.spaceId;
  }
  if (target.kind === "inviteLink") {
    const tokenHash = await hashInvitationToken(target.token);
    const [row] = await db
      .select({ spaceId: spaces.id })
      .from(spaceInviteLinks)
      .innerJoin(spaces, eq(spaces.id, spaceInviteLinks.spaceId))
      .where(and(eq(spaceInviteLinks.tokenHash, tokenHash), isNull(spaces.deletedAt)));
    return row?.spaceId;
  }
  const [row] = await db
    .select({ spaceId: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.id, target.spaceId), isNull(spaces.deletedAt)));
  return row?.spaceId;
}

/**
 * Creates a pending Access request for a non-member referencing a Space resource.
 * Enforces: already-member check, 24-hour per-Account per-Space cooldown, and at most one pending request per Space.
 * Output intentionally excludes Space name, key, color, and item name.
 */
export async function createAccessRequest(
  db: SpacesDatabase,
  write: WriteContext,
  input: CreateAccessRequestInput,
): Promise<
  { readonly ok: true; readonly output: CreateAccessRequestOutput } | AccessRequestStoreRefusal
> {
  const spaceId = await resolveTargetSpaceId(db, input.target);
  if (!spaceId) return { ok: false, reason: "not_found" };

  const [existingMembership] = await db
    .select({ accountId: spaceMemberships.accountId })
    .from(spaceMemberships)
    .where(
      and(eq(spaceMemberships.spaceId, spaceId), eq(spaceMemberships.accountId, write.accountId)),
    );
  if (existingMembership) return { ok: false, reason: "already_member" };

  const cooldownSince = write.now - ACCESS_REQUEST_COOLDOWN_MS;
  const [recentRequest] = await db
    .select({ id: spaceAccessRequests.id })
    .from(spaceAccessRequests)
    .where(
      and(
        eq(spaceAccessRequests.accountId, write.accountId),
        eq(spaceAccessRequests.spaceId, spaceId),
        gt(spaceAccessRequests.createdAt, cooldownSince),
      ),
    )
    .limit(1);
  if (recentRequest) return { ok: false, reason: "access_request_rate_limited" };

  const [existingPending] = await db
    .select({ id: spaceAccessRequests.id })
    .from(spaceAccessRequests)
    .where(
      and(
        eq(spaceAccessRequests.spaceId, spaceId),
        eq(spaceAccessRequests.accountId, write.accountId),
        eq(spaceAccessRequests.status, "pending"),
      ),
    )
    .limit(1);
  if (existingPending) return { ok: false, reason: "access_request_already_pending" };

  const requestId = uuidv7(write.now);
  const note = input.message && input.message.length > 0 ? input.message : null;

  const spaceLive = sql<boolean>`exists (select 1 from ${spaces} where ${spaces.id} = ${spaceId} and ${spaces.deletedAt} is null)`;
  const notMember = sql<boolean>`not exists (select 1 from ${spaceMemberships} where ${spaceMemberships.spaceId} = ${spaceId} and ${spaceMemberships.accountId} = ${write.accountId})`;
  const outsideCooldown = sql<boolean>`not exists (select 1 from ${spaceAccessRequests} where ${spaceAccessRequests.accountId} = ${write.accountId} and ${spaceAccessRequests.spaceId} = ${spaceId} and ${spaceAccessRequests.createdAt} > ${cooldownSince})`;
  const noPending = sql<boolean>`not exists (select 1 from ${spaceAccessRequests} where ${spaceAccessRequests.spaceId} = ${spaceId} and ${spaceAccessRequests.accountId} = ${write.accountId} and ${spaceAccessRequests.status} = 'pending')`;

  const [inserted] = await db
    .insert(spaceAccessRequests)
    .select(
      db
        .select({
          id: sql`${requestId}`.as("id"),
          spaceId: sql`${spaceId}`.as("space_id"),
          accountId: sql`${write.accountId}`.as("account_id"),
          message: sql`${note}`.as("message"),
          status: sql`'pending'`.as("status"),
          decidedBy: sql`null`.as("decided_by"),
          decidedAt: sql`null`.as("decided_at"),
          createdAt: sql`${write.now}`.as("created_at"),
        })
        .from(sql`(select 1)`)
        .where(and(spaceLive, notMember, outsideCooldown, noPending, write.accountNotDeleting)),
    )
    .returning({ id: spaceAccessRequests.id, createdAt: spaceAccessRequests.createdAt });

  if (inserted) {
    return {
      ok: true,
      output: { id: inserted.id, status: "pending", createdAt: inserted.createdAt },
    };
  }

  // Re-diagnose the race cleanly.
  const [racedMember] = await db
    .select({ accountId: spaceMemberships.accountId })
    .from(spaceMemberships)
    .where(
      and(eq(spaceMemberships.spaceId, spaceId), eq(spaceMemberships.accountId, write.accountId)),
    );
  if (racedMember) return { ok: false, reason: "already_member" };

  const [racedRecent] = await db
    .select({ id: spaceAccessRequests.id })
    .from(spaceAccessRequests)
    .where(
      and(
        eq(spaceAccessRequests.accountId, write.accountId),
        eq(spaceAccessRequests.spaceId, spaceId),
        gt(spaceAccessRequests.createdAt, cooldownSince),
      ),
    )
    .limit(1);
  if (racedRecent) return { ok: false, reason: "access_request_rate_limited" };

  const [racedPending] = await db
    .select({ id: spaceAccessRequests.id })
    .from(spaceAccessRequests)
    .where(
      and(
        eq(spaceAccessRequests.spaceId, spaceId),
        eq(spaceAccessRequests.accountId, write.accountId),
        eq(spaceAccessRequests.status, "pending"),
      ),
    )
    .limit(1);
  if (racedPending) return { ok: false, reason: "access_request_already_pending" };

  const [stillLive] = await db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.id, spaceId), isNull(spaces.deletedAt)));
  if (!stillLive) return { ok: false, reason: "not_found" };

  return { ok: false, reason: "account_deleting" };
}

/**
 * Returns whether the caller already has a pending Access request (or active membership) for `target`.
 * Never discloses whether an unknown/deleted Space exists.
 */
export async function readAccessRequestStatus(
  db: SpacesDatabase,
  accountId: string,
  target: AccessRequestTarget,
): Promise<AccessRequestStatusOutput> {
  const spaceId = await resolveTargetSpaceId(db, target);
  if (!spaceId) return { status: "none" };

  const [member] = await db
    .select({ accountId: spaceMemberships.accountId })
    .from(spaceMemberships)
    .where(and(eq(spaceMemberships.spaceId, spaceId), eq(spaceMemberships.accountId, accountId)));
  if (member) return { status: "alreadyMember", spaceId };

  const [pending] = await db
    .select({ id: spaceAccessRequests.id, createdAt: spaceAccessRequests.createdAt })
    .from(spaceAccessRequests)
    .where(
      and(
        eq(spaceAccessRequests.spaceId, spaceId),
        eq(spaceAccessRequests.accountId, accountId),
        eq(spaceAccessRequests.status, "pending"),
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
  db: SpacesDatabase,
  write: WriteContext,
  requestId: string,
): Promise<{ readonly ok: true; readonly withdrawn: true } | AccessRequestStoreRefusal> {
  const [row] = await db
    .select({
      id: spaceAccessRequests.id,
      status: spaceAccessRequests.status,
    })
    .from(spaceAccessRequests)
    .where(
      and(
        eq(spaceAccessRequests.id, requestId),
        eq(spaceAccessRequests.accountId, write.accountId),
      ),
    );
  if (!row) return { ok: false, reason: "not_found" };
  if (row.status === "withdrawn") return { ok: true, withdrawn: true };
  if (row.status !== "pending") return { ok: false, reason: "access_request_already_decided" };

  const [updated] = await db
    .update(spaceAccessRequests)
    .set({ status: "withdrawn", decidedAt: write.now })
    .where(
      and(
        eq(spaceAccessRequests.id, requestId),
        eq(spaceAccessRequests.accountId, write.accountId),
        eq(spaceAccessRequests.status, "pending"),
        write.accountNotDeleting,
      ),
    )
    .returning({ id: spaceAccessRequests.id });

  if (updated) return { ok: true, withdrawn: true };

  const [raced] = await db
    .select({ status: spaceAccessRequests.status })
    .from(spaceAccessRequests)
    .where(
      and(
        eq(spaceAccessRequests.id, requestId),
        eq(spaceAccessRequests.accountId, write.accountId),
      ),
    );
  if (!raced) return { ok: false, reason: "not_found" };
  if (raced.status === "withdrawn") return { ok: true, withdrawn: true };
  if (raced.status !== "pending") return { ok: false, reason: "access_request_already_decided" };
  return { ok: false, reason: "account_deleting" };
}

/** Lists pending Access requests for a Space, newest first (requires invite permission). */
export async function listPendingAccessRequests(
  db: SpacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
  spaceId: string,
): Promise<
  { readonly ok: true; readonly requests: SpaceAccessRequest[] } | AccessRequestStoreRefusal
> {
  const access = await checkApproveAccess(db, accountId, spaceId);
  if (!access.ok) return access;

  const rows = await db
    .select({
      id: spaceAccessRequests.id,
      spaceId: spaceAccessRequests.spaceId,
      accountId: spaceAccessRequests.accountId,
      message: spaceAccessRequests.message,
      createdAt: spaceAccessRequests.createdAt,
    })
    .from(spaceAccessRequests)
    .where(and(eq(spaceAccessRequests.spaceId, spaceId), eq(spaceAccessRequests.status, "pending")))
    .orderBy(desc(spaceAccessRequests.createdAt), desc(spaceAccessRequests.id));

  if (rows.length === 0) return { ok: true, requests: [] };

  const requesterProfiles = await profiles([...new Set(rows.map((row) => row.accountId))]);
  const profileMap = new Map(requesterProfiles.map((profile) => [profile.id, profile]));

  return {
    ok: true,
    requests: rows.map((row) => {
      const profile = profileMap.get(row.accountId);
      return {
        id: row.id,
        spaceId: row.spaceId,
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
  db: SpacesDatabase,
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
      id: spaceAccessRequests.id,
      spaceId: spaceAccessRequests.spaceId,
      accountId: spaceAccessRequests.accountId,
      status: spaceAccessRequests.status,
      decidedBy: spaceAccessRequests.decidedBy,
    })
    .from(spaceAccessRequests)
    .where(
      and(eq(spaceAccessRequests.id, input.requestId), eq(spaceAccessRequests.spaceId, input.id)),
    );
  if (!row) return { ok: false, reason: "not_found" };

  const requestedRole: SpaceInviteRole = input.role ?? "member";
  if (row.status !== "pending") {
    return classifyDecidedApproval(db, row, write.accountId, requestedRole);
  }

  const [approverProfile] = await deps.memberProfiles([write.accountId]);
  const approverName = approverProfile?.name ?? "Someone";
  const bothAccountsNotDeleting = sql<boolean>`(${write.accountNotDeleting}) and (${deps.accountNotDeleting(row.accountId)})`;

  const admitted = await admitMember(db, {
    spaceId: input.id,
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
    const actualRole: SpaceInviteRole = admitted.space.role === "guest" ? "guest" : "member";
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
      id: spaceAccessRequests.id,
      spaceId: spaceAccessRequests.spaceId,
      accountId: spaceAccessRequests.accountId,
      status: spaceAccessRequests.status,
      decidedBy: spaceAccessRequests.decidedBy,
    })
    .from(spaceAccessRequests)
    .where(
      and(eq(spaceAccessRequests.id, input.requestId), eq(spaceAccessRequests.spaceId, input.id)),
    );
  if (!raced) return { ok: false, reason: "not_found" };
  return classifyDecidedApproval(db, raced, write.accountId, requestedRole);
}

async function classifyDecidedApproval(
  db: SpacesDatabase,
  row: {
    readonly id: string;
    readonly spaceId: string;
    readonly accountId: string;
    readonly status: string;
    readonly decidedBy: string | null;
  },
  callerAccountId: string,
  fallbackRole: SpaceInviteRole,
): Promise<
  { readonly ok: true; readonly output: ApproveAccessRequestOutput } | AccessRequestStoreRefusal
> {
  if (row.status === "approved" && row.decidedBy === callerAccountId) {
    const [membership] = await db
      .select({ role: spaceMemberships.role })
      .from(spaceMemberships)
      .where(
        and(
          eq(spaceMemberships.spaceId, row.spaceId),
          eq(spaceMemberships.accountId, row.accountId),
        ),
      );
    const role: SpaceInviteRole =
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
  db: SpacesDatabase,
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
      id: spaceAccessRequests.id,
      spaceId: spaceAccessRequests.spaceId,
      accountId: spaceAccessRequests.accountId,
      status: spaceAccessRequests.status,
      decidedBy: spaceAccessRequests.decidedBy,
    })
    .from(spaceAccessRequests)
    .where(
      and(eq(spaceAccessRequests.id, input.requestId), eq(spaceAccessRequests.spaceId, input.id)),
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

  const spaceLive = sql<boolean>`exists (select 1 from ${spaces} where ${spaces.id} = ${input.id} and ${spaces.deletedAt} is null)`;
  const claimDecline = db
    .update(spaceAccessRequests)
    .set({ status: "declined", decidedBy: write.accountId, decidedAt: write.now })
    .where(
      and(
        eq(spaceAccessRequests.id, row.id),
        eq(spaceAccessRequests.spaceId, input.id),
        eq(spaceAccessRequests.status, "pending"),
        spaceLive,
        write.accountNotDeleting,
      ),
    )
    .returning({ id: spaceAccessRequests.id });

  const claimed = sql<boolean>`exists (select 1 from ${spaceAccessRequests} where ${spaceAccessRequests.id} = ${row.id} and ${spaceAccessRequests.status} = 'declined' and ${spaceAccessRequests.decidedBy} = ${write.accountId} and ${spaceAccessRequests.decidedAt} = ${write.now})`;

  const insertNotification = db.insert(accountNotifications).select(
    db
      .select({
        id: sql`${uuidv7(write.now)}`.as("id"),
        accountId: sql`${row.accountId}`.as("account_id"),
        kind: sql`'access_request_declined'`.as("kind"),
        payload: sql`${serializeAccessRequestDecisionPayload({
          spaceId: input.id,
          spaceName: access.access.spaceName,
          spaceColor: spaceColorSchema.parse(access.access.spaceColor),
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
    .select({ status: spaceAccessRequests.status, decidedBy: spaceAccessRequests.decidedBy })
    .from(spaceAccessRequests)
    .where(
      and(eq(spaceAccessRequests.id, input.requestId), eq(spaceAccessRequests.spaceId, input.id)),
    );
  if (!raced) return { ok: false, reason: "not_found" };
  if (raced.status === "declined" && raced.decidedBy === write.accountId) {
    return { ok: true, output: { id: row.id, status: "declined" } };
  }
  if (raced.status !== "pending") return { ok: false, reason: "access_request_already_decided" };

  const [stillLive] = await db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.id, input.id), isNull(spaces.deletedAt)));
  if (!stillLive) return { ok: false, reason: "not_found" };

  return { ok: false, reason: "account_deleting" };
}
