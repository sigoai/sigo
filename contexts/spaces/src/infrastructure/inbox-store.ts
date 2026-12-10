import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";

import type { SpaceEntitlement } from "../application/space-entitlement.ts";
import {
  accountNotificationSchema,
  spaceColorSchema,
  spaceInviteRoleSchema,
  type AccountNotification,
  type MarkNotificationReadOutput,
  type SpaceInboxAccessRequestItem,
  type SpaceInboxInvitationItem,
  type SpaceInboxItem,
  type SpaceInboxOutput,
  type SpaceInboxOwnershipTransferItem,
} from "../contract.ts";
import {
  accessRequestDecisionPayloadSchema,
  invitationAcceptedPayloadSchema,
  removedFromSpacePayloadSchema,
  transferDecisionPayloadSchema,
  type AccessRequestDecisionNotificationPayload,
  type InvitationAcceptedNotificationPayload,
  type RemovedFromSpaceNotificationPayload,
  type TransferDecisionNotificationPayload,
} from "../domain/account-notification-payload.ts";
import { normalizeInvitationEmail } from "../domain/invitation-token.ts";
import { checkCanJoinSpace, checkCanOwnSpace, countOwnedSpaces } from "./member-admission.ts";
import type { MemberProfiles } from "./member-store.ts";
import {
  accountNotifications,
  spaceAccessRequests,
  spaceInvitations,
  spaceMemberships,
  spaceOwnershipTransfers,
  spaces,
} from "./schema.ts";
import type { SpacesDatabase } from "./space-queries.ts";

// Account-level Space Inbox queries and informational notification persistence (ADR-0052, SIGO-586).
// Actionable items are derived live from source tables (`space_invitations`; later tickets add
// `space_access_requests` and `space_transfers`) with no stored copies, so acting on any device resolves
// the item everywhere at once. Informational notifications live in `account_notifications` and clear when read.

const UNREAD_NOTIFICATIONS_LIMIT = 50;

export interface AccountInboxDeps {
  readonly memberProfiles: MemberProfiles;
  readonly entitlement: SpaceEntitlement;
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
 * Derives pending, non-expired invitations for the caller's verified email in live Spaces they are not already in.
 * Returns empty when the Account's email is unverified.
 */
async function listPendingInvitationsForInbox(
  db: SpacesDatabase,
  deps: AccountInboxDeps,
  accountId: string,
  caller: CallerProfile | undefined,
  now: number,
): Promise<SpaceInboxInvitationItem[]> {
  if (!caller || !caller.emailVerified) return [];
  const normalizedEmail = normalizeInvitationEmail(caller.email);
  const alreadyMember = sql<boolean>`exists (select 1 from ${spaceMemberships} where ${spaceMemberships.spaceId} = ${spaceInvitations.spaceId} and ${spaceMemberships.accountId} = ${accountId})`;

  const rows = await db
    .select({
      id: spaceInvitations.id,
      spaceId: spaces.id,
      spaceName: spaces.name,
      spaceColor: spaces.color,
      invitedBy: spaceInvitations.invitedBy,
      role: spaceInvitations.role,
      createdAt: spaceInvitations.createdAt,
      expiresAt: spaceInvitations.expiresAt,
    })
    .from(spaceInvitations)
    .innerJoin(spaces, eq(spaces.id, spaceInvitations.spaceId))
    .where(
      and(
        eq(spaceInvitations.email, normalizedEmail),
        eq(spaceInvitations.status, "pending"),
        gt(spaceInvitations.expiresAt, now),
        isNull(spaces.deletedAt),
        sql`not ${alreadyMember}`,
      ),
    )
    .orderBy(desc(spaceInvitations.createdAt), desc(spaceInvitations.id));

  if (rows.length === 0) return [];

  const hasMemberInvite = rows.some((row) => row.role === "member");
  const [inviterProfiles, canJoinMember] = await Promise.all([
    deps.memberProfiles([...new Set(rows.map((row) => row.invitedBy))]),
    hasMemberInvite ? checkCanJoinSpace(db, deps.entitlement, accountId, "member") : true,
  ]);
  const inviterNames = new Map(inviterProfiles.map((profile) => [profile.id, profile.name]));

  return rows.map((row) => {
    const role = spaceInviteRoleSchema.parse(row.role);
    return {
      kind: "invitation" as const,
      id: row.id,
      space: {
        id: row.spaceId,
        name: row.spaceName,
        color: spaceColorSchema.parse(row.spaceColor),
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
 * Derives pending Access requests for every live Space where `accountId` may invite
 * (Owner always; Member while `members_can_invite` is on; never Guests).
 */
async function listPendingAccessRequestsForInbox(
  db: SpacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
): Promise<SpaceInboxAccessRequestItem[]> {
  const requesterAlreadyMember = sql<boolean>`exists (select 1 from ${spaceMemberships} m2 where m2.space_id = ${spaceAccessRequests.spaceId} and m2.account_id = ${spaceAccessRequests.accountId})`;

  const rows = await db
    .select({
      id: spaceAccessRequests.id,
      spaceId: spaces.id,
      spaceName: spaces.name,
      spaceColor: spaces.color,
      requesterAccountId: spaceAccessRequests.accountId,
      message: spaceAccessRequests.message,
      createdAt: spaceAccessRequests.createdAt,
    })
    .from(spaceAccessRequests)
    .innerJoin(spaces, eq(spaces.id, spaceAccessRequests.spaceId))
    .innerJoin(
      spaceMemberships,
      and(eq(spaceMemberships.spaceId, spaces.id), eq(spaceMemberships.accountId, accountId)),
    )
    .where(
      and(
        eq(spaceAccessRequests.status, "pending"),
        isNull(spaces.deletedAt),
        or(
          eq(spaceMemberships.role, "owner"),
          and(eq(spaceMemberships.role, "member"), eq(spaces.membersCanInvite, true)),
        ),
        sql`not ${requesterAlreadyMember}`,
      ),
    )
    .orderBy(desc(spaceAccessRequests.createdAt), desc(spaceAccessRequests.id));

  if (rows.length === 0) return [];

  const requesterProfiles = await profiles([...new Set(rows.map((row) => row.requesterAccountId))]);
  const profileMap = new Map(requesterProfiles.map((profile) => [profile.id, profile]));

  return rows.map((row) => {
    const profile = profileMap.get(row.requesterAccountId);
    return {
      kind: "access_request" as const,
      id: row.id,
      space: {
        id: row.spaceId,
        name: row.spaceName,
        color: spaceColorSchema.parse(row.spaceColor),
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
 * Derives pending ownership transfer requests addressed to `accountId` in live Spaces where the caller is still an
 * active `member` and the initiator is still the `owner`.
 */
async function listPendingTransfersForInbox(
  db: SpacesDatabase,
  deps: AccountInboxDeps,
  accountId: string,
): Promise<SpaceInboxOwnershipTransferItem[]> {
  const fromStillOwner = sql<boolean>`exists (select 1 from ${spaceMemberships} where ${spaceMemberships.spaceId} = ${spaceOwnershipTransfers.spaceId} and ${spaceMemberships.accountId} = ${spaceOwnershipTransfers.fromAccountId} and ${spaceMemberships.role} = 'owner')`;
  const toStillMember = sql<boolean>`exists (select 1 from ${spaceMemberships} where ${spaceMemberships.spaceId} = ${spaceOwnershipTransfers.spaceId} and ${spaceMemberships.accountId} = ${accountId} and ${spaceMemberships.role} = 'member')`;

  const rows = await db
    .select({
      id: spaceOwnershipTransfers.id,
      spaceId: spaces.id,
      spaceName: spaces.name,
      spaceColor: spaces.color,
      fromAccountId: spaceOwnershipTransfers.fromAccountId,
      createdAt: spaceOwnershipTransfers.createdAt,
    })
    .from(spaceOwnershipTransfers)
    .innerJoin(spaces, eq(spaces.id, spaceOwnershipTransfers.spaceId))
    .where(
      and(
        eq(spaceOwnershipTransfers.toAccountId, accountId),
        eq(spaceOwnershipTransfers.status, "pending"),
        eq(spaces.ownerAccountId, spaceOwnershipTransfers.fromAccountId),
        isNull(spaces.deletedAt),
        fromStillOwner,
        toStillMember,
      ),
    )
    .orderBy(desc(spaceOwnershipTransfers.createdAt), desc(spaceOwnershipTransfers.id));

  if (rows.length === 0) return [];

  const [fromProfiles, ownedSpaceCount] = await Promise.all([
    deps.memberProfiles([...new Set(rows.map((row) => row.fromAccountId))]),
    countOwnedSpaces(db, accountId),
  ]);
  const canOwn = await checkCanOwnSpace(db, deps.entitlement, accountId, ownedSpaceCount);
  const fromNames = new Map(fromProfiles.map((profile) => [profile.id, profile.name]));

  return rows.map((row) => ({
    kind: "ownership_transfer" as const,
    id: row.id,
    space: {
      id: row.spaceId,
      name: row.spaceName,
      color: spaceColorSchema.parse(row.spaceColor),
    },
    fromName: fromNames.get(row.fromAccountId) ?? "Someone",
    canOwn,
    ownedSpaceCount,
    createdAt: row.createdAt,
  }));
}

async function listUnreadNotifications(
  db: SpacesDatabase,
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
        readonly kind: "removed_from_space";
        readonly payload: RemovedFromSpaceNotificationPayload;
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
    } else if (row.kind === "removed_from_space") {
      const parsed = removedFromSpacePayloadSchema.safeParse(raw);
      if (!parsed.success) continue;
      parsedRows.push({
        id: row.id,
        kind: "removed_from_space",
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
        space: {
          id: row.payload.spaceId,
          name: row.payload.spaceName,
          color: row.payload.spaceColor,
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
        space: {
          id: row.payload.spaceId,
          name: row.payload.spaceName,
          color: row.payload.spaceColor,
        },
        actorName: actorNames.get(row.payload.actorAccountId) ?? row.payload.actorName,
        createdAt: row.createdAt,
      });
    }
    return accountNotificationSchema.parse({
      id: row.id,
      kind: "removed_from_space",
      space: {
        id: row.payload.spaceId,
        name: row.payload.spaceName,
        color: row.payload.spaceColor,
      },
      createdAt: row.createdAt,
    });
  });
}

/**
 * Lists account-level Space Inbox actionable items (`Needs you`) and unread informational notifications (`Done`).
 * Newest first within each list. Future tickets extend `items` with ownership transfers (SIGO-591) without
 * changing the endpoint shape.
 */
export async function listAccountSpaceInbox(
  db: SpacesDatabase,
  deps: AccountInboxDeps,
  accountId: string,
  now: number,
): Promise<SpaceInboxOutput> {
  const [caller] = await deps.memberProfiles([accountId]);
  const [invitations, accessRequests, transfers, notifications] = await Promise.all([
    listPendingInvitationsForInbox(db, deps, accountId, caller, now),
    listPendingAccessRequestsForInbox(db, deps.memberProfiles, accountId),
    listPendingTransfersForInbox(db, deps, accountId),
    listUnreadNotifications(db, deps.memberProfiles, accountId),
  ]);

  const items: SpaceInboxItem[] = [...invitations, ...accessRequests, ...transfers].toSorted(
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
  db: SpacesDatabase,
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
