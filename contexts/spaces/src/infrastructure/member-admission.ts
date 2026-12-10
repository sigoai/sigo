import { and, asc, count, eq, isNull, ne, sql, type SQL } from "drizzle-orm";

import type { SpaceEntitlement } from "../application/space-entitlement.ts";
import {
  MAX_MEMBERS_PER_SPACE,
  MAX_SPACES_PER_OWNER,
  spaceColorSchema,
  type Space,
  type SpaceInviteRole,
  type SpaceMemberVia,
} from "../contract.ts";
import {
  serializeAccessRequestDecisionPayload,
  serializeInvitationAcceptedPayload,
} from "../domain/account-notification-payload.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import {
  accountNotifications,
  spaceAccessRequests,
  spaceInvitations,
  spaceMemberEvents,
  spaceMemberships,
  spaces,
} from "./schema.ts";
import { findSpace, type SpacesDatabase } from "./space-queries.ts";

// Shared member admission operation (ADR-0052): every join path (email invitation, Invite link, Access request,
// transfer) converges here so idempotency, the per-person join quota check, the 200-member abuse cap, and the
// append-only `joined` membership event live in one place.

export interface AdmitMemberInput {
  readonly spaceId: string;
  readonly accountId: string;
  readonly role: SpaceInviteRole;
  readonly via: Exclude<SpaceMemberVia, "created">;
  readonly invitedBy: string | null;
  readonly now: number;
  readonly accountNotDeleting: SQL<boolean>;
  readonly entitlement: SpaceEntitlement;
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
  | { readonly ok: true; readonly space: Space; readonly alreadyMember: boolean }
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

/** Counts live (not deleted) Spaces owned by `accountId` (ADR-0052). */
export async function countOwnedSpaces(db: SpacesDatabase, accountId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(spaces)
    .where(and(eq(spaces.ownerAccountId, accountId), isNull(spaces.deletedAt)));
  return row?.value ?? 0;
}

/**
 * Checks whether `entitlement` allows `accountId` to own another live Space (creating, restoring, or accepting an
 * ownership transfer). Enforces the operational cap (`MAX_SPACES_PER_OWNER`) alongside `entitlement.canOwnSpace`.
 */
export async function checkCanOwnSpace(
  db: SpacesDatabase,
  entitlement: SpaceEntitlement,
  accountId: string,
  ownedCount?: number,
): Promise<boolean> {
  const countOwned = ownedCount ?? (await countOwnedSpaces(db, accountId));
  if (countOwned >= MAX_SPACES_PER_OWNER) return false;
  if (!entitlement.canOwnSpace) return true;
  return entitlement.canOwnSpace(accountId, countOwned);
}

/**
 * Counts live Spaces the Account has joined as a `member` that it does not own (ADR-0052).
 * Owned Spaces use a separate quota, and Guest memberships are never limited.
 */
export async function countJoinedMemberSpaces(
  db: SpacesDatabase,
  accountId: string,
): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(spaceMemberships)
    .innerJoin(spaces, eq(spaces.id, spaceMemberships.spaceId))
    .where(
      and(
        eq(spaceMemberships.accountId, accountId),
        eq(spaceMemberships.role, "member"),
        ne(spaces.ownerAccountId, accountId),
        isNull(spaces.deletedAt),
      ),
    );
  return row?.value ?? 0;
}

/**
 * Name of the oldest live Space `accountId` has joined as a non-owned `member`, for `/join` upgrade copy
 * (`You're already a member of <Space>. On Free, you can join one other Space as a Member.`).
 */
export async function findJoinedMemberSpaceName(
  db: SpacesDatabase,
  accountId: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ name: spaces.name })
    .from(spaceMemberships)
    .innerJoin(spaces, eq(spaces.id, spaceMemberships.spaceId))
    .where(
      and(
        eq(spaceMemberships.accountId, accountId),
        eq(spaceMemberships.role, "member"),
        ne(spaces.ownerAccountId, accountId),
        isNull(spaces.deletedAt),
      ),
    )
    .orderBy(asc(spaceMemberships.joinedAt), asc(spaces.id))
    .limit(1);
  return row?.name;
}

/** Checks whether `entitlement` allows `accountId` to join a Space as `role`. Guests are always allowed. */
export async function checkCanJoinSpace(
  db: SpacesDatabase,
  entitlement: SpaceEntitlement,
  accountId: string,
  role: SpaceInviteRole,
): Promise<boolean> {
  if (role === "guest" || !entitlement.canJoin) return true;
  const joinedCount = await countJoinedMemberSpaces(db, accountId);
  return entitlement.canJoin(accountId, role, joinedCount);
}

/**
 * Admits `accountId` into `spaceId` with `role` and records a `joined` event in `space_member_events`.
 * Idempotent when `accountId` is already an active member (existing role is preserved and no duplicate event is written).
 * When `claimInvitationId` is set, marking that pending invitation accepted runs in the same D1 batch so a concurrent
 * acceptance by another Account cannot admit both people.
 */
export async function admitMember(
  db: SpacesDatabase,
  input: AdmitMemberInput,
): Promise<AdmitMemberResult> {
  const {
    spaceId,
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

  const [liveSpace] = await db
    .select({ id: spaces.id, name: spaces.name, color: spaces.color })
    .from(spaces)
    .where(and(eq(spaces.id, spaceId), isNull(spaces.deletedAt)));
  if (!liveSpace) return { ok: false, reason: "not_found" };

  const existing = await findSpace(db, accountId, spaceId);
  if (existing) {
    if (claimInvitationId) {
      await db
        .update(spaceInvitations)
        .set({ status: "accepted", respondedAt: now, acceptedBy: accountId })
        .where(
          and(
            eq(spaceInvitations.id, claimInvitationId),
            eq(spaceInvitations.spaceId, spaceId),
            eq(spaceInvitations.status, "pending"),
            sql`${spaceInvitations.expiresAt} > ${now}`,
            accountNotDeleting,
          ),
        );
    }
    if (claimAccessRequest) {
      const claimed = await db
        .update(spaceAccessRequests)
        .set({
          status: "approved",
          decidedBy: claimAccessRequest.approverAccountId,
          decidedAt: now,
        })
        .where(
          and(
            eq(spaceAccessRequests.id, claimAccessRequest.id),
            eq(spaceAccessRequests.spaceId, spaceId),
            eq(spaceAccessRequests.status, "pending"),
            accountNotDeleting,
          ),
        )
        .returning({ id: spaceAccessRequests.id });
      if (claimed.length === 0) return { ok: false, reason: "access_request_race" };
    }
    return { ok: true, space: existing, alreadyMember: true };
  }

  if (!(await checkCanJoinSpace(db, entitlement, accountId, role))) {
    return { ok: false, reason: "join_limit_reached" };
  }

  const currentMembers = sql<number>`(select count(*) from ${spaceMemberships} where ${spaceMemberships.spaceId} = ${spaceId})`;
  const isMember = sql<boolean>`exists (select 1 from ${spaceMemberships} where ${spaceMemberships.spaceId} = ${spaceId} and ${spaceMemberships.accountId} = ${accountId})`;
  const spaceLive = sql<boolean>`exists (select 1 from ${spaces} where ${spaces.id} = ${spaceId} and ${spaces.deletedAt} is null)`;
  const capacityOrMember = sql<boolean>`(${currentMembers} < ${MAX_MEMBERS_PER_SPACE} or ${isMember})`;

  const eventId = uuidv7(now);
  const notificationStatement =
    via === "invitation" && invitedBy !== null && invitedBy !== accountId
      ? db.insert(accountNotifications).select(
          db
            .select({
              id: sql`${uuidv7(now)}`.as("id"),
              accountId: sql`${invitedBy}`.as("account_id"),
              kind: sql`'invitation_accepted'`.as("kind"),
              payload: sql`${serializeInvitationAcceptedPayload({
                spaceId,
                spaceName: liveSpace.name,
                spaceColor: spaceColorSchema.parse(liveSpace.color),
                actorAccountId: accountId,
                actorName: memberName ?? "Someone",
              })}`.as("payload"),
              readAt: sql`null`.as("read_at"),
              createdAt: spaceMemberships.joinedAt,
            })
            .from(spaceMemberships)
            .where(
              and(
                eq(spaceMemberships.spaceId, spaceId),
                eq(spaceMemberships.accountId, accountId),
                eq(spaceMemberships.joinedAt, now),
                eq(spaceMemberships.via, via),
              ),
            ),
        )
      : undefined;

  if (claimInvitationId) {
    const claimInvitation = db
      .update(spaceInvitations)
      .set({ status: "accepted", respondedAt: now, acceptedBy: accountId })
      .where(
        and(
          eq(spaceInvitations.id, claimInvitationId),
          eq(spaceInvitations.spaceId, spaceId),
          eq(spaceInvitations.status, "pending"),
          sql`${spaceInvitations.expiresAt} > ${now}`,
          spaceLive,
          capacityOrMember,
          accountNotDeleting,
        ),
      )
      .returning({ id: spaceInvitations.id });

    const claimed = sql<boolean>`exists (select 1 from ${spaceInvitations} where ${spaceInvitations.id} = ${claimInvitationId} and ${spaceInvitations.status} = 'accepted' and ${spaceInvitations.acceptedBy} = ${accountId} and ${spaceInvitations.respondedAt} = ${now})`;

    const insertMembership = db
      .insert(spaceMemberships)
      .select(
        db
          .select({
            spaceId: sql`${spaceId}`.as("space_id"),
            accountId: sql`${accountId}`.as("account_id"),
            role: sql`${role}`.as("role"),
            joinedAt: sql`${now}`.as("joined_at"),
            invitedBy: sql`${invitedBy}`.as("invited_by"),
            via: sql`${via}`.as("via"),
          })
          .from(sql`(select 1)`)
          .where(
            and(
              claimed,
              sql`not ${isMember}`,
              sql`${currentMembers} < ${MAX_MEMBERS_PER_SPACE}`,
              accountNotDeleting,
            ),
          ),
      )
      .returning({ accountId: spaceMemberships.accountId });

    const insertJoinedEvent = db.insert(spaceMemberEvents).select(
      db
        .select({
          id: sql`${eventId}`.as("id"),
          spaceId: spaceMemberships.spaceId,
          kind: sql`'joined'`.as("kind"),
          actorAccountId: sql`${invitedBy}`.as("actor_account_id"),
          subjectAccountId: spaceMemberships.accountId,
          subjectEmail: sql`null`.as("subject_email"),
          role: spaceMemberships.role,
          via: spaceMemberships.via,
          createdAt: spaceMemberships.joinedAt,
        })
        .from(spaceMemberships)
        .where(
          and(
            eq(spaceMemberships.spaceId, spaceId),
            eq(spaceMemberships.accountId, accountId),
            eq(spaceMemberships.joinedAt, now),
            eq(spaceMemberships.via, via),
          ),
        ),
    );

    const diagnose = db
      .select({
        members: currentMembers,
        allowed: sql<number>`${accountNotDeleting}`,
        live: sql<number>`${spaceLive}`,
      })
      .from(sql`(select 1)`);

    const [claimedRows, insertedRows, , diagnosticRows] = notificationStatement
      ? await db.batch([
          claimInvitation,
          insertMembership,
          insertJoinedEvent,
          diagnose,
          notificationStatement,
        ])
      : await db.batch([claimInvitation, insertMembership, insertJoinedEvent, diagnose]);

    if (claimedRows.length > 0) {
      const space = await findSpace(db, accountId, spaceId);
      if (space) return { ok: true, space, alreadyMember: insertedRows.length === 0 };
    }

    const [state] = diagnosticRows;
    if (!state?.live) return { ok: false, reason: "not_found" };
    if (!state.allowed) return { ok: false, reason: "account_deleting" };
    if ((state.members ?? 0) >= MAX_MEMBERS_PER_SPACE) {
      return { ok: false, reason: "member_limit_reached" };
    }
    return { ok: false, reason: "invitation_race" };
  }

  if (claimAccessRequest) {
    const claimRequest = db
      .update(spaceAccessRequests)
      .set({
        status: "approved",
        decidedBy: claimAccessRequest.approverAccountId,
        decidedAt: now,
      })
      .where(
        and(
          eq(spaceAccessRequests.id, claimAccessRequest.id),
          eq(spaceAccessRequests.spaceId, spaceId),
          eq(spaceAccessRequests.status, "pending"),
          spaceLive,
          capacityOrMember,
          accountNotDeleting,
        ),
      )
      .returning({ id: spaceAccessRequests.id });

    const claimed = sql<boolean>`exists (select 1 from ${spaceAccessRequests} where ${spaceAccessRequests.id} = ${claimAccessRequest.id} and ${spaceAccessRequests.status} = 'approved' and ${spaceAccessRequests.decidedBy} = ${claimAccessRequest.approverAccountId} and ${spaceAccessRequests.decidedAt} = ${now})`;

    const insertMembership = db
      .insert(spaceMemberships)
      .select(
        db
          .select({
            spaceId: sql`${spaceId}`.as("space_id"),
            accountId: sql`${accountId}`.as("account_id"),
            role: sql`${role}`.as("role"),
            joinedAt: sql`${now}`.as("joined_at"),
            invitedBy: sql`${invitedBy}`.as("invited_by"),
            via: sql`${via}`.as("via"),
          })
          .from(sql`(select 1)`)
          .where(
            and(
              claimed,
              sql`not ${isMember}`,
              sql`${currentMembers} < ${MAX_MEMBERS_PER_SPACE}`,
              accountNotDeleting,
            ),
          ),
      )
      .returning({ accountId: spaceMemberships.accountId });

    const eventNotYetRecorded = sql<boolean>`not exists (select 1 from ${spaceMemberEvents} where ${spaceMemberEvents.spaceId} = ${spaceId} and ${spaceMemberEvents.subjectAccountId} = ${accountId} and ${spaceMemberEvents.kind} = 'joined' and ${spaceMemberEvents.via} = ${via} and ${spaceMemberEvents.createdAt} = ${now})`;

    const insertJoinedEvent = db.insert(spaceMemberEvents).select(
      db
        .select({
          id: sql`${eventId}`.as("id"),
          spaceId: spaceMemberships.spaceId,
          kind: sql`'joined'`.as("kind"),
          actorAccountId: sql`${invitedBy}`.as("actor_account_id"),
          subjectAccountId: spaceMemberships.accountId,
          subjectEmail: sql`null`.as("subject_email"),
          role: spaceMemberships.role,
          via: spaceMemberships.via,
          createdAt: spaceMemberships.joinedAt,
        })
        .from(spaceMemberships)
        .where(
          and(
            claimed,
            eventNotYetRecorded,
            eq(spaceMemberships.spaceId, spaceId),
            eq(spaceMemberships.accountId, accountId),
            eq(spaceMemberships.joinedAt, now),
            eq(spaceMemberships.via, via),
          ),
        ),
    );

    const approvalNotification = db.insert(accountNotifications).select(
      db
        .select({
          id: sql`${uuidv7(now)}`.as("id"),
          accountId: sql`${accountId}`.as("account_id"),
          kind: sql`'access_request_approved'`.as("kind"),
          payload: sql`${serializeAccessRequestDecisionPayload({
            spaceId,
            spaceName: liveSpace.name,
            spaceColor: spaceColorSchema.parse(liveSpace.color),
            actorAccountId: claimAccessRequest.approverAccountId,
            actorName: claimAccessRequest.approverName,
          })}`.as("payload"),
          readAt: sql`null`.as("read_at"),
          createdAt: spaceMemberships.joinedAt,
        })
        .from(spaceMemberships)
        .where(
          and(
            claimed,
            eq(spaceMemberships.spaceId, spaceId),
            eq(spaceMemberships.accountId, accountId),
            eq(spaceMemberships.joinedAt, now),
            eq(spaceMemberships.via, via),
          ),
        ),
    );

    const diagnose = db
      .select({
        members: currentMembers,
        allowed: sql<number>`${accountNotDeleting}`,
        live: sql<number>`${spaceLive}`,
      })
      .from(sql`(select 1)`);

    const [claimedRows, insertedRows, , , diagnosticRows] = await db.batch([
      claimRequest,
      insertMembership,
      insertJoinedEvent,
      approvalNotification,
      diagnose,
    ]);

    if (claimedRows.length > 0) {
      const space = await findSpace(db, accountId, spaceId);
      if (space) return { ok: true, space, alreadyMember: insertedRows.length === 0 };
    }

    const [state] = diagnosticRows;
    if (!state?.live) return { ok: false, reason: "not_found" };
    if (!state.allowed) return { ok: false, reason: "account_deleting" };
    if ((state.members ?? 0) >= MAX_MEMBERS_PER_SPACE) {
      return { ok: false, reason: "member_limit_reached" };
    }
    return { ok: false, reason: "access_request_race" };
  }

  const insertMembership = db
    .insert(spaceMemberships)
    .select(
      db
        .select({
          spaceId: sql`${spaceId}`.as("space_id"),
          accountId: sql`${accountId}`.as("account_id"),
          role: sql`${role}`.as("role"),
          joinedAt: sql`${now}`.as("joined_at"),
          invitedBy: sql`${invitedBy}`.as("invited_by"),
          via: sql`${via}`.as("via"),
        })
        .from(sql`(select 1)`)
        .where(
          and(
            spaceLive,
            sql`not ${isMember}`,
            sql`${currentMembers} < ${MAX_MEMBERS_PER_SPACE}`,
            accountNotDeleting,
          ),
        ),
    )
    .returning({ accountId: spaceMemberships.accountId });

  const insertJoinedEvent = db.insert(spaceMemberEvents).select(
    db
      .select({
        id: sql`${eventId}`.as("id"),
        spaceId: spaceMemberships.spaceId,
        kind: sql`'joined'`.as("kind"),
        actorAccountId: sql`${invitedBy}`.as("actor_account_id"),
        subjectAccountId: spaceMemberships.accountId,
        subjectEmail: sql`null`.as("subject_email"),
        role: spaceMemberships.role,
        via: spaceMemberships.via,
        createdAt: spaceMemberships.joinedAt,
      })
      .from(spaceMemberships)
      .where(
        and(
          eq(spaceMemberships.spaceId, spaceId),
          eq(spaceMemberships.accountId, accountId),
          eq(spaceMemberships.joinedAt, now),
          eq(spaceMemberships.via, via),
        ),
      ),
  );

  const diagnose = db
    .select({
      members: currentMembers,
      allowed: sql<number>`${accountNotDeleting}`,
      live: sql<number>`${spaceLive}`,
    })
    .from(sql`(select 1)`);

  const [insertedRows, , diagnosticRows] = notificationStatement
    ? await db.batch([insertMembership, insertJoinedEvent, diagnose, notificationStatement])
    : await db.batch([insertMembership, insertJoinedEvent, diagnose]);
  const space = await findSpace(db, accountId, spaceId);
  if (space) return { ok: true, space, alreadyMember: insertedRows.length === 0 };

  const [state] = diagnosticRows;
  if (!state?.live) return { ok: false, reason: "not_found" };
  if (!state.allowed) return { ok: false, reason: "account_deleting" };
  return { ok: false, reason: "member_limit_reached" };
}
