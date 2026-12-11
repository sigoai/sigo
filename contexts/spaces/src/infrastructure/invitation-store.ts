import { and, asc, count, desc, eq, gt, isNull, lte, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { z } from "zod";

import type { SpaceEntitlement } from "../application/space-entitlement.ts";
import {
  ZERO_MEMBER_IMPACT,
  type SpaceMembershipEffects,
} from "../application/space-membership-effects.ts";
import {
  INVITATION_DAY_WINDOW_MS,
  INVITATION_TTL_MS,
  MAX_INVITATIONS_PER_ACCOUNT_PER_DAY,
  MAX_MEMBERS_PER_SPACE,
  spaceColorSchema,
  spaceInviteRoleSchema,
  spaceRoleSchema,
  type AcceptInvitationOutput,
  type CheckInvitationsInput,
  type CheckInvitationsOutput,
  type CreateInvitationsInput,
  type CreateInvitationsOutput,
  type InvitationActionInput,
  type InvitationCreateItem,
  type PreviewInvitationOutput,
  type RespondInvitationInput,
  type RevokeInvitationOutput,
  type SpaceInvitation,
  type SpaceInviteRole,
  type SpaceRole,
} from "../contract.ts";
import {
  generateInvitationToken,
  hashInvitationToken,
  normalizeInvitationEmail,
} from "../domain/invitation-token.ts";
import { roleCanInvite } from "../domain/space-roles.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import { admitMember, checkCanJoinSpace, findJoinedMemberSpaceName } from "./member-admission.ts";
import type { MemberProfiles, MemberProfilesByEmails } from "./member-store.ts";
import { spaceInvitations, spaceMemberEvents, spaceMemberships, spaces } from "./schema.ts";
import { findSpace, memberCount, type SpacesDatabase, type WriteContext } from "./space-queries.ts";

// D1 reads and writes for Space email invitations (ADR-0052, SIGO-583).
// Tokens are 32 random bytes stored only as SHA-256 hex; 7-day expiry is derived from `expires_at`.

export interface InvitationEmailDeliveryInput {
  readonly to: string;
  readonly spaceName: string;
  readonly inviterName: string;
  readonly role: SpaceInviteRole;
  readonly token: string;
  readonly initiatorAccountId: string;
}

export type InvitationEmailDeliveryStatus = "sent" | "skipped" | "rate_limited" | "failed";

export type SendInvitationEmail = (
  input: InvitationEmailDeliveryInput,
) => Promise<InvitationEmailDeliveryStatus>;

export interface SpaceInvitationPushInput {
  readonly recipientAccountId: string;
  readonly spaceId: string;
  readonly spaceName: string;
  readonly inviterName: string;
  readonly role: SpaceInviteRole;
  readonly invitationId: string;
}

export type SendSpaceInvitationPush = (input: SpaceInvitationPushInput) => Promise<void>;

export interface InvitationStoreDeps {
  readonly memberProfiles: MemberProfiles;
  readonly memberProfilesByEmails?: MemberProfilesByEmails | undefined;
  readonly sendInvitationEmail: SendInvitationEmail;
  readonly notifyInvitationPush?: SendSpaceInvitationPush | undefined;
  readonly entitlement: SpaceEntitlement;
}

export type InvitationStoreRefusal = {
  readonly ok: false;
  readonly reason:
    | "not_found"
    | "owner_only"
    | "guest_read_only"
    | "member_limit_reached"
    | "join_limit_reached"
    | "invitation_expired"
    | "invitation_revoked"
    | "invitation_already_accepted"
    | "invitation_rate_limited"
    | "invitation_delivery_failed"
    | "account_deleting";
};

const emailSchema = z.email();
const PREVIEW_MEMBER_LIMIT = 4;

interface InviterSpaceAccess {
  readonly role: SpaceRole;
  readonly spaceName: string;
  readonly memberCount: number;
}

/** Verifies the Account belongs to a live Space and has permission to invite (Owner, or Member while enabled). */
async function checkInviteAccess(
  db: SpacesDatabase,
  accountId: string,
  spaceId: string,
): Promise<{ readonly ok: true; readonly access: InviterSpaceAccess } | InvitationStoreRefusal> {
  const [row] = await db
    .select({
      role: spaceMemberships.role,
      membersCanInvite: spaces.membersCanInvite,
      spaceName: spaces.name,
      memberCount,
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
    access: { role, spaceName: row.spaceName, memberCount: row.memberCount },
  };
}

/** Counts invitation sends by `accountId` within the rolling 24-hour abuse window. */
async function countDailyInvitations(
  db: SpacesDatabase,
  accountId: string,
  now: number,
): Promise<number> {
  const since = now - INVITATION_DAY_WINDOW_MS;
  const [row] = await db
    .select({ value: count() })
    .from(spaceMemberEvents)
    .where(
      and(
        eq(spaceMemberEvents.kind, "invited"),
        eq(spaceMemberEvents.actorAccountId, accountId),
        gt(spaceMemberEvents.createdAt, since),
      ),
    );
  return row?.value ?? 0;
}

/** Counts pending (non-expired) invitations issued by `accountId` in `spaceId`. */
export async function countPendingInvitationsByInviter(
  db: SpacesDatabase,
  spaceId: string,
  accountId: string,
  now: number,
): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(spaceInvitations)
    .where(
      and(
        eq(spaceInvitations.spaceId, spaceId),
        eq(spaceInvitations.invitedBy, accountId),
        eq(spaceInvitations.status, "pending"),
        gt(spaceInvitations.expiresAt, now),
      ),
    );
  return row?.value ?? 0;
}

/**
 * Statement that revokes all pending invitations issued by `accountId` in `spaceId`, meant to run inside
 * the member removal / leave D1 batch (ADR-0052). When `guard` is provided, revocations apply only if the
 * membership departure itself succeeds.
 */
export function revokePendingInvitationsByInviter(
  db: SpacesDatabase,
  spaceId: string,
  accountId: string,
  now: number,
  guard?: SQL<boolean>,
): BatchItem<"sqlite"> {
  return db
    .update(spaceInvitations)
    .set({ status: "revoked", respondedAt: now })
    .where(
      and(
        eq(spaceInvitations.spaceId, spaceId),
        eq(spaceInvitations.invitedBy, accountId),
        eq(spaceInvitations.status, "pending"),
        guard,
      ),
    );
}

/**
 * Default `SpaceMembershipEffects` implementation wired with `space_invitations`: reports pending invitations issued
 * by a departing member in `impact` and atomically revokes them inside the removal/leave D1 batch (ADR-0052).
 */
export function createInvitationMembershipEffects(
  now: () => number = () => Date.now(),
): SpaceMembershipEffects {
  return {
    impact: async (db, spaceId, accountId) => ({
      ...ZERO_MEMBER_IMPACT,
      pendingInvitations: await countPendingInvitationsByInviter(db, spaceId, accountId, now()),
    }),
    onMemberDeparting: (db, { spaceId, accountId, now: at, guard }) => [
      revokePendingInvitationsByInviter(db, spaceId, accountId, at, guard),
    ],
    onMemberDemotedToGuest: () => [],
  };
}

/**
 * Returns the subset of normalized emails whose existing Sigo Account is currently blocked by `entitlement.canJoin`
 * for `role`. Guests are never limited, and emails without an existing Account return false (new signups have 0
 * joined Spaces).
 */
async function findNeedsUpgradeEmails(
  db: SpacesDatabase,
  deps: Pick<InvitationStoreDeps, "memberProfilesByEmails" | "entitlement">,
  normalizedEmails: readonly string[],
  role: SpaceInviteRole,
): Promise<Set<string>> {
  const blocked = new Set<string>();
  if (
    role === "guest" ||
    normalizedEmails.length === 0 ||
    !deps.memberProfilesByEmails ||
    !deps.entitlement.canJoin
  ) {
    return blocked;
  }
  const matched = await deps.memberProfilesByEmails(normalizedEmails);
  if (matched.length === 0) return blocked;
  const checks = await Promise.all(
    matched.map(async (profile) => ({
      email: normalizeInvitationEmail(profile.email),
      canJoin: await checkCanJoinSpace(db, deps.entitlement, profile.id, role),
    })),
  );
  for (const check of checks) {
    if (!check.canJoin) blocked.add(check.email);
  }
  return blocked;
}

/**
 * Pre-checks whether invitee emails will need to upgrade to join as `role` (ADR-0052, decision 0105).
 * Available only to members who may invite on a live Space; never blocks sending an invitation.
 */
export async function checkInvitations(
  db: SpacesDatabase,
  deps: Pick<InvitationStoreDeps, "memberProfilesByEmails" | "entitlement">,
  accountId: string,
  input: CheckInvitationsInput,
): Promise<
  { readonly ok: true; readonly output: CheckInvitationsOutput } | InvitationStoreRefusal
> {
  const checked = await checkInviteAccess(db, accountId, input.id);
  if (!checked.ok) return checked;

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of input.emails) {
    const normalized = normalizeInvitationEmail(raw.trim());
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    unique.push(normalized);
  }
  const validEmails = unique.filter((email) => emailSchema.safeParse(email).success);
  const needsUpgrade = await findNeedsUpgradeEmails(db, deps, validEmails, input.role);
  return {
    ok: true,
    output: {
      results: unique.map((email) => ({
        email,
        needsUpgrade: needsUpgrade.has(email),
      })),
    },
  };
}

/**
 * Invites one or more email addresses into a Space with `role`, returning one status per unique email.
 * At most one pending invitation exists per `(space_id, email)`; re-inviting rotates the token and extends expiry.
 */
export async function createInvitations(
  db: SpacesDatabase,
  deps: InvitationStoreDeps,
  write: WriteContext,
  input: CreateInvitationsInput,
): Promise<
  { readonly ok: true; readonly output: CreateInvitationsOutput } | InvitationStoreRefusal
> {
  const checked = await checkInviteAccess(db, write.accountId, input.id);
  if (!checked.ok) return checked;
  if (checked.access.memberCount >= MAX_MEMBERS_PER_SPACE) {
    return { ok: false, reason: "member_limit_reached" };
  }

  const [eligibility] = await db
    .select({ allowed: sql<number>`${write.accountNotDeleting}` })
    .from(sql`(select 1)`);
  if (!eligibility?.allowed) return { ok: false, reason: "account_deleting" };

  const memberRows = await db
    .select({ accountId: spaceMemberships.accountId })
    .from(spaceMemberships)
    .where(eq(spaceMemberships.spaceId, input.id));
  const profileRows = await deps.memberProfiles([
    write.accountId,
    ...memberRows.map((row) => row.accountId),
  ]);
  const memberEmails = new Set<string>();
  let inviterName = "Someone";
  for (const profile of profileRows) {
    if (profile.id === write.accountId) inviterName = profile.name;
    if (memberRows.some((row) => row.accountId === profile.id)) {
      memberEmails.add(normalizeInvitationEmail(profile.email));
    }
  }

  const candidateEmails = [
    ...new Set(
      input.emails
        .map((raw) => normalizeInvitationEmail(raw.trim()))
        .filter((email) => emailSchema.safeParse(email).success && !memberEmails.has(email)),
    ),
  ];
  const [upgradeEmails, recipientProfiles] = await Promise.all([
    findNeedsUpgradeEmails(db, deps, candidateEmails, input.role),
    deps.notifyInvitationPush && deps.memberProfilesByEmails && candidateEmails.length > 0
      ? deps.memberProfilesByEmails(candidateEmails)
      : Promise.resolve([]),
  ]);
  const verifiedRecipientByEmail = new Map<string, string>();
  for (const profile of recipientProfiles) {
    if (profile.emailVerified) {
      verifiedRecipientByEmail.set(normalizeInvitationEmail(profile.email), profile.id);
    }
  }

  let sentToday = await countDailyInvitations(db, write.accountId, write.now);
  const seen = new Set<string>();
  const results: InvitationCreateItem[] = [];

  for (const raw of input.emails) {
    const trimmed = raw.trim();
    const normalized = normalizeInvitationEmail(trimmed);
    if (seen.has(normalized)) continue;
    seen.add(normalized);

    if (!emailSchema.safeParse(normalized).success) {
      results.push({ email: trimmed, status: "invalidEmail" });
      continue;
    }
    if (memberEmails.has(normalized)) {
      results.push({ email: normalized, status: "alreadyMember" });
      continue;
    }
    if (sentToday >= MAX_INVITATIONS_PER_ACCOUNT_PER_DAY) {
      results.push({ email: normalized, status: "rateLimited" });
      continue;
    }

    const token = generateInvitationToken();
    const tokenHash = await hashInvitationToken(token);
    const expiresAt = write.now + INVITATION_TTL_MS;
    const eventId = uuidv7(write.now);

    const [existingPending] = await db
      .select({
        id: spaceInvitations.id,
        role: spaceInvitations.role,
        invitedBy: spaceInvitations.invitedBy,
        tokenHash: spaceInvitations.tokenHash,
        expiresAt: spaceInvitations.expiresAt,
        createdAt: spaceInvitations.createdAt,
      })
      .from(spaceInvitations)
      .where(
        and(
          eq(spaceInvitations.spaceId, input.id),
          eq(spaceInvitations.email, normalized),
          eq(spaceInvitations.status, "pending"),
        ),
      );

    const needsUpgrade = upgradeEmails.has(normalized);
    const ownedByOther =
      existingPending !== undefined &&
      checked.access.role !== "owner" &&
      existingPending.invitedBy !== write.accountId;

    // A Member cannot hijack, overwrite, or learn about an active pending invitation issued by someone else.
    if (ownedByOther && existingPending.expiresAt > write.now) {
      results.push({ email: normalized, status: "sent", needsUpgrade });
      continue;
    }

    let invitationId: string;
    let resent = false;
    let previousSnapshot:
      | {
          readonly role: string;
          readonly invitedBy: string;
          readonly tokenHash: string;
          readonly expiresAt: number;
          readonly createdAt: number;
        }
      | undefined;

    if (existingPending && !ownedByOther) {
      resent = true;
      invitationId = existingPending.id;
      previousSnapshot = {
        role: existingPending.role,
        invitedBy: existingPending.invitedBy,
        tokenHash: existingPending.tokenHash,
        expiresAt: existingPending.expiresAt,
        createdAt: existingPending.createdAt,
      };
      const [updated] = await db.batch([
        db
          .update(spaceInvitations)
          .set({
            role: input.role,
            invitedBy: write.accountId,
            tokenHash,
            expiresAt,
            createdAt: write.now,
          })
          .where(
            and(
              eq(spaceInvitations.id, existingPending.id),
              eq(spaceInvitations.status, "pending"),
              eq(spaceInvitations.tokenHash, existingPending.tokenHash),
              checked.access.role === "owner"
                ? undefined
                : eq(spaceInvitations.invitedBy, write.accountId),
              write.accountNotDeleting,
            ),
          )
          .returning({ id: spaceInvitations.id }),
        db.insert(spaceMemberEvents).select(
          db
            .select({
              id: sql`${eventId}`.as("id"),
              spaceId: sql`${input.id}`.as("space_id"),
              kind: sql`'invited'`.as("kind"),
              actorAccountId: sql`${write.accountId}`.as("actor_account_id"),
              subjectAccountId: sql`null`.as("subject_account_id"),
              subjectEmail: sql`${normalized}`.as("subject_email"),
              role: sql`${input.role}`.as("role"),
              via: sql`'invitation'`.as("via"),
              createdAt: sql`${write.now}`.as("created_at"),
            })
            .from(sql`(select 1)`)
            .where(
              and(
                sql`exists (select 1 from ${spaceInvitations} where ${spaceInvitations.id} = ${existingPending.id} and ${spaceInvitations.tokenHash} = ${tokenHash})`,
                write.accountNotDeleting,
              ),
            ),
        ),
      ]);
      if (updated.length === 0) {
        const [stillAllowed] = await db
          .select({ allowed: sql<number>`${write.accountNotDeleting}` })
          .from(sql`(select 1)`);
        if (!stillAllowed?.allowed) return { ok: false, reason: "account_deleting" };
        results.push({ email: normalized, status: "sent", needsUpgrade });
        continue;
      }
    } else {
      invitationId = uuidv7(write.now);
      const retireExpired =
        ownedByOther && existingPending
          ? db
              .update(spaceInvitations)
              .set({ status: "revoked", respondedAt: write.now })
              .where(
                and(
                  eq(spaceInvitations.id, existingPending.id),
                  eq(spaceInvitations.status, "pending"),
                  lte(spaceInvitations.expiresAt, write.now),
                  write.accountNotDeleting,
                ),
              )
          : undefined;
      const noOtherPending = sql<boolean>`not exists (select 1 from ${spaceInvitations} where ${spaceInvitations.spaceId} = ${input.id} and ${spaceInvitations.email} = ${normalized} and ${spaceInvitations.status} = 'pending')`;
      const insertInvitation = db
        .insert(spaceInvitations)
        .select(
          db
            .select({
              id: sql`${invitationId}`.as("id"),
              spaceId: sql`${input.id}`.as("space_id"),
              email: sql`${normalized}`.as("email"),
              role: sql`${input.role}`.as("role"),
              invitedBy: sql`${write.accountId}`.as("invited_by"),
              tokenHash: sql`${tokenHash}`.as("token_hash"),
              status: sql`'pending'`.as("status"),
              expiresAt: sql`${expiresAt}`.as("expires_at"),
              createdAt: sql`${write.now}`.as("created_at"),
              respondedAt: sql`null`.as("responded_at"),
              acceptedBy: sql`null`.as("accepted_by"),
            })
            .from(sql`(select 1)`)
            .where(and(noOtherPending, write.accountNotDeleting)),
        )
        .returning({ id: spaceInvitations.id });
      const insertEvent = db.insert(spaceMemberEvents).select(
        db
          .select({
            id: sql`${eventId}`.as("id"),
            spaceId: sql`${input.id}`.as("space_id"),
            kind: sql`'invited'`.as("kind"),
            actorAccountId: sql`${write.accountId}`.as("actor_account_id"),
            subjectAccountId: sql`null`.as("subject_account_id"),
            subjectEmail: sql`${normalized}`.as("subject_email"),
            role: sql`${input.role}`.as("role"),
            via: sql`'invitation'`.as("via"),
            createdAt: sql`${write.now}`.as("created_at"),
          })
          .from(sql`(select 1)`)
          .where(
            and(
              sql`exists (select 1 from ${spaceInvitations} where ${spaceInvitations.id} = ${invitationId} and ${spaceInvitations.tokenHash} = ${tokenHash})`,
              write.accountNotDeleting,
            ),
          ),
      );
      const inserted = retireExpired
        ? (await db.batch([retireExpired, insertInvitation, insertEvent]))[1]
        : (await db.batch([insertInvitation, insertEvent]))[0];
      if (inserted.length === 0) {
        const [stillAllowed] = await db
          .select({ allowed: sql<number>`${write.accountNotDeleting}` })
          .from(sql`(select 1)`);
        if (!stillAllowed?.allowed) return { ok: false, reason: "account_deleting" };
        results.push({ email: normalized, status: "sent", needsUpgrade });
        continue;
      }
    }

    sentToday += 1;

    const delivery = await deps.sendInvitationEmail({
      to: normalized,
      spaceName: checked.access.spaceName,
      inviterName,
      role: input.role,
      token,
      initiatorAccountId: write.accountId,
    });

    if (delivery === "rate_limited") {
      if (previousSnapshot) {
        await db.batch([
          db
            .update(spaceInvitations)
            .set({
              role: previousSnapshot.role,
              invitedBy: previousSnapshot.invitedBy,
              tokenHash: previousSnapshot.tokenHash,
              expiresAt: previousSnapshot.expiresAt,
              createdAt: previousSnapshot.createdAt,
            })
            .where(
              and(
                eq(spaceInvitations.id, invitationId),
                eq(spaceInvitations.status, "pending"),
                eq(spaceInvitations.tokenHash, tokenHash),
              ),
            ),
          db.delete(spaceMemberEvents).where(eq(spaceMemberEvents.id, eventId)),
        ]);
      } else {
        await db.batch([
          db
            .delete(spaceInvitations)
            .where(
              and(
                eq(spaceInvitations.id, invitationId),
                eq(spaceInvitations.status, "pending"),
                eq(spaceInvitations.tokenHash, tokenHash),
              ),
            ),
          db.delete(spaceMemberEvents).where(eq(spaceMemberEvents.id, eventId)),
        ]);
      }
      sentToday -= 1;
      results.push({ email: normalized, status: "rateLimited" });
      continue;
    }

    if (delivery === "failed") {
      if (previousSnapshot) {
        await db.batch([
          db
            .update(spaceInvitations)
            .set({
              role: previousSnapshot.role,
              invitedBy: previousSnapshot.invitedBy,
              tokenHash: previousSnapshot.tokenHash,
              expiresAt: previousSnapshot.expiresAt,
              createdAt: previousSnapshot.createdAt,
            })
            .where(
              and(
                eq(spaceInvitations.id, invitationId),
                eq(spaceInvitations.status, "pending"),
                eq(spaceInvitations.tokenHash, tokenHash),
              ),
            ),
          db.delete(spaceMemberEvents).where(eq(spaceMemberEvents.id, eventId)),
        ]);
        sentToday -= 1;
        results.push({ email: normalized, status: "failed", needsUpgrade });
        continue;
      }
      const invitation: SpaceInvitation = {
        id: invitationId,
        spaceId: input.id,
        email: normalized,
        role: input.role,
        invitedBy: { accountId: write.accountId, name: inviterName },
        createdAt: write.now,
        expiresAt,
        canRevoke: true,
        ...(needsUpgrade && { needsUpgrade: true }),
      };
      results.push({ email: normalized, status: "failed", invitation, needsUpgrade });
      continue;
    }

    const invitation: SpaceInvitation = {
      id: invitationId,
      spaceId: input.id,
      email: normalized,
      role: input.role,
      invitedBy: { accountId: write.accountId, name: inviterName },
      createdAt: write.now,
      expiresAt,
      canRevoke: true,
      ...(needsUpgrade && { needsUpgrade: true }),
    };

    const recipientAccountId = verifiedRecipientByEmail.get(normalized);
    if (recipientAccountId && deps.notifyInvitationPush) {
      await deps.notifyInvitationPush({
        recipientAccountId,
        spaceId: input.id,
        spaceName: checked.access.spaceName,
        inviterName,
        role: input.role,
        invitationId,
      });
    }

    results.push({
      email: normalized,
      status: "sent",
      invitation,
      needsUpgrade,
      ...(resent && { resent: true }),
    });
  }

  return { ok: true, output: { results } };
}

/**
 * Lists non-expired pending invitations for a Space. The Owner sees all pending invitations; a Member (when
 * `Members can invite` is on) sees only invitations they sent so other invitees' emails stay private.
 */
export async function listPendingInvitations(
  db: SpacesDatabase,
  deps: Pick<InvitationStoreDeps, "memberProfiles" | "memberProfilesByEmails" | "entitlement">,
  accountId: string,
  spaceId: string,
  now: number,
): Promise<
  { readonly ok: true; readonly invitations: SpaceInvitation[] } | InvitationStoreRefusal
> {
  const checked = await checkInviteAccess(db, accountId, spaceId);
  if (!checked.ok) return checked;

  const isOwner = checked.access.role === "owner";
  const rows = await db
    .select({
      id: spaceInvitations.id,
      spaceId: spaceInvitations.spaceId,
      email: spaceInvitations.email,
      role: spaceInvitations.role,
      invitedBy: spaceInvitations.invitedBy,
      createdAt: spaceInvitations.createdAt,
      expiresAt: spaceInvitations.expiresAt,
    })
    .from(spaceInvitations)
    .where(
      and(
        eq(spaceInvitations.spaceId, spaceId),
        eq(spaceInvitations.status, "pending"),
        gt(spaceInvitations.expiresAt, now),
        isOwner ? undefined : eq(spaceInvitations.invitedBy, accountId),
      ),
    )
    .orderBy(desc(spaceInvitations.createdAt), desc(spaceInvitations.id));

  const memberInviteEmails = rows
    .filter((row) => row.role === "member")
    .map((row) => normalizeInvitationEmail(row.email));
  const [inviterProfiles, upgradeEmails] = await Promise.all([
    deps.memberProfiles(rows.map((row) => row.invitedBy)),
    findNeedsUpgradeEmails(db, deps, memberInviteEmails, "member"),
  ]);
  const namesById = new Map(inviterProfiles.map((profile) => [profile.id, profile.name]));

  const invitations: SpaceInvitation[] = [];
  for (const row of rows) {
    const role = spaceInviteRoleSchema.parse(row.role);
    const needsUpgrade =
      role === "member" && upgradeEmails.has(normalizeInvitationEmail(row.email));
    invitations.push({
      id: row.id,
      spaceId: row.spaceId,
      email: row.email,
      role,
      invitedBy: {
        accountId: row.invitedBy,
        name: namesById.get(row.invitedBy) ?? "Former member",
      },
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      canRevoke: isOwner || row.invitedBy === accountId,
      ...(needsUpgrade && { needsUpgrade: true }),
    });
  }

  return { ok: true, invitations };
}

/**
 * Revokes a pending invitation. The Owner can revoke any invitation in the Space; a Member (while `Members can invite`
 * is on) can revoke only invitations they sent.
 */
export async function revokeInvitation(
  db: SpacesDatabase,
  write: WriteContext,
  input: InvitationActionInput,
): Promise<
  { readonly ok: true; readonly revoked: RevokeInvitationOutput } | InvitationStoreRefusal
> {
  const checked = await checkInviteAccess(db, write.accountId, input.id);
  if (!checked.ok) return checked;

  const [row] = await db
    .select({
      id: spaceInvitations.id,
      email: spaceInvitations.email,
      role: spaceInvitations.role,
      invitedBy: spaceInvitations.invitedBy,
      status: spaceInvitations.status,
    })
    .from(spaceInvitations)
    .where(
      and(eq(spaceInvitations.id, input.invitationId), eq(spaceInvitations.spaceId, input.id)),
    );

  if (!row || row.status !== "pending") return { ok: false, reason: "not_found" };
  if (checked.access.role !== "owner" && row.invitedBy !== write.accountId) {
    return { ok: false, reason: "owner_only" };
  }

  const [updated] = await db
    .update(spaceInvitations)
    .set({ status: "revoked", respondedAt: write.now })
    .where(
      and(
        eq(spaceInvitations.id, input.invitationId),
        eq(spaceInvitations.spaceId, input.id),
        eq(spaceInvitations.status, "pending"),
        write.accountNotDeleting,
      ),
    )
    .returning({ id: spaceInvitations.id });

  if (!updated) {
    const [eligibility] = await db
      .select({ allowed: sql<number>`${write.accountNotDeleting}` })
      .from(sql`(select 1)`);
    return eligibility?.allowed
      ? { ok: false, reason: "not_found" }
      : { ok: false, reason: "account_deleting" };
  }

  return {
    ok: true,
    revoked: {
      id: row.id,
      email: row.email,
      role: spaceInviteRoleSchema.parse(row.role),
    },
  };
}

/**
 * Resends a pending invitation: rotates the secret token, extends `expires_at` by 7 days, and emails the invitee.
 */
export async function resendInvitation(
  db: SpacesDatabase,
  deps: InvitationStoreDeps,
  write: WriteContext,
  input: InvitationActionInput,
): Promise<{ readonly ok: true; readonly invitation: SpaceInvitation } | InvitationStoreRefusal> {
  const checked = await checkInviteAccess(db, write.accountId, input.id);
  if (!checked.ok) return checked;

  const [row] = await db
    .select({
      id: spaceInvitations.id,
      spaceId: spaceInvitations.spaceId,
      email: spaceInvitations.email,
      role: spaceInvitations.role,
      invitedBy: spaceInvitations.invitedBy,
      status: spaceInvitations.status,
      tokenHash: spaceInvitations.tokenHash,
      expiresAt: spaceInvitations.expiresAt,
      createdAt: spaceInvitations.createdAt,
    })
    .from(spaceInvitations)
    .where(
      and(eq(spaceInvitations.id, input.invitationId), eq(spaceInvitations.spaceId, input.id)),
    );

  if (!row || row.status !== "pending") return { ok: false, reason: "not_found" };
  if (checked.access.role !== "owner" && row.invitedBy !== write.accountId) {
    return { ok: false, reason: "owner_only" };
  }

  if (
    (await countDailyInvitations(db, write.accountId, write.now)) >=
    MAX_INVITATIONS_PER_ACCOUNT_PER_DAY
  ) {
    return { ok: false, reason: "invitation_rate_limited" };
  }

  const role = spaceInviteRoleSchema.parse(row.role);
  const token = generateInvitationToken();
  const tokenHash = await hashInvitationToken(token);
  const expiresAt = write.now + INVITATION_TTL_MS;
  const eventId = uuidv7(write.now);

  const [updated] = await db.batch([
    db
      .update(spaceInvitations)
      .set({
        tokenHash,
        expiresAt,
        createdAt: write.now,
      })
      .where(
        and(
          eq(spaceInvitations.id, row.id),
          eq(spaceInvitations.spaceId, input.id),
          eq(spaceInvitations.status, "pending"),
          eq(spaceInvitations.tokenHash, row.tokenHash),
          write.accountNotDeleting,
        ),
      )
      .returning({ id: spaceInvitations.id }),
    db.insert(spaceMemberEvents).select(
      db
        .select({
          id: sql`${eventId}`.as("id"),
          spaceId: sql`${input.id}`.as("space_id"),
          kind: sql`'invited'`.as("kind"),
          actorAccountId: sql`${write.accountId}`.as("actor_account_id"),
          subjectAccountId: sql`null`.as("subject_account_id"),
          subjectEmail: sql`${row.email}`.as("subject_email"),
          role: sql`${role}`.as("role"),
          via: sql`'invitation'`.as("via"),
          createdAt: sql`${write.now}`.as("created_at"),
        })
        .from(sql`(select 1)`)
        .where(
          and(
            sql`exists (select 1 from ${spaceInvitations} where ${spaceInvitations.id} = ${row.id} and ${spaceInvitations.tokenHash} = ${tokenHash})`,
            write.accountNotDeleting,
          ),
        ),
    ),
  ]);

  if (updated.length === 0) {
    const [eligibility] = await db
      .select({ allowed: sql<number>`${write.accountNotDeleting}` })
      .from(sql`(select 1)`);
    return eligibility?.allowed
      ? { ok: false, reason: "not_found" }
      : { ok: false, reason: "account_deleting" };
  }

  const [inviterProfile] = await deps.memberProfiles([row.invitedBy]);
  const [senderProfile] =
    row.invitedBy === write.accountId
      ? [inviterProfile]
      : await deps.memberProfiles([write.accountId]);
  const inviterName = inviterProfile?.name ?? "Former member";
  const senderName = senderProfile?.name ?? inviterName;

  const delivery = await deps.sendInvitationEmail({
    to: row.email,
    spaceName: checked.access.spaceName,
    inviterName: senderName,
    role,
    token,
    initiatorAccountId: write.accountId,
  });
  if (delivery === "rate_limited" || delivery === "failed") {
    await db.batch([
      db
        .update(spaceInvitations)
        .set({
          tokenHash: row.tokenHash,
          expiresAt: row.expiresAt,
          createdAt: row.createdAt,
        })
        .where(
          and(
            eq(spaceInvitations.id, row.id),
            eq(spaceInvitations.spaceId, input.id),
            eq(spaceInvitations.status, "pending"),
            eq(spaceInvitations.tokenHash, tokenHash),
          ),
        ),
      db.delete(spaceMemberEvents).where(eq(spaceMemberEvents.id, eventId)),
    ]);
    return {
      ok: false,
      reason:
        delivery === "rate_limited" ? "invitation_rate_limited" : "invitation_delivery_failed",
    };
  }

  if (deps.notifyInvitationPush && deps.memberProfilesByEmails) {
    const matched = await deps.memberProfilesByEmails([row.email]);
    const recipient = matched.find(
      (profile) => profile.emailVerified && normalizeInvitationEmail(profile.email) === row.email,
    );
    if (recipient) {
      await deps.notifyInvitationPush({
        recipientAccountId: recipient.id,
        spaceId: row.spaceId,
        spaceName: checked.access.spaceName,
        inviterName: senderName,
        role,
        invitationId: row.id,
      });
    }
  }

  return {
    ok: true,
    invitation: {
      id: row.id,
      spaceId: row.spaceId,
      email: row.email,
      role,
      invitedBy: { accountId: row.invitedBy, name: inviterName },
      createdAt: write.now,
      expiresAt,
      canRevoke: checked.access.role === "owner" || row.invitedBy === write.accountId,
    },
  };
}

interface InvitationPreviewRow {
  readonly id: string;
  readonly spaceId: string;
  readonly email: string;
  readonly role: string;
  readonly invitedBy: string;
  readonly status: string;
  readonly expiresAt: number;
}

interface PreviewViewerProfile {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly emailVerified: boolean;
}

async function buildInvitationPreview(
  db: SpacesDatabase,
  deps: Pick<InvitationStoreDeps, "memberProfiles" | "entitlement">,
  row: InvitationPreviewRow | undefined,
  viewerAccountId: string | undefined,
  viewerProfile: PreviewViewerProfile | undefined,
  now: number,
): Promise<PreviewInvitationOutput> {
  const viewerBasic = viewerProfile
    ? { email: viewerProfile.email, name: viewerProfile.name }
    : undefined;

  if (!row) return { status: "revoked", ...(viewerBasic && { viewer: viewerBasic }) };

  const [spaceRow] = await db
    .select({
      id: spaces.id,
      name: spaces.name,
      color: spaces.color,
      memberCount,
    })
    .from(spaces)
    .where(and(eq(spaces.id, row.spaceId), isNull(spaces.deletedAt)));

  if (!spaceRow) return { status: "revoked", ...(viewerBasic && { viewer: viewerBasic }) };

  const previewSpace = {
    id: spaceRow.id,
    name: spaceRow.name,
    color: spaceColorSchema.parse(spaceRow.color),
    memberCount: spaceRow.memberCount,
  };

  const viewerMembership = viewerAccountId
    ? await db
        .select({ role: spaceMemberships.role })
        .from(spaceMemberships)
        .where(
          and(
            eq(spaceMemberships.spaceId, row.spaceId),
            eq(spaceMemberships.accountId, viewerAccountId),
          ),
        )
    : [];
  const isViewerMember = viewerMembership.length > 0;

  if (row.status === "accepted") {
    if (isViewerMember && viewerBasic) {
      return { status: "alreadyMember", space: previewSpace, viewer: viewerBasic };
    }
    return { status: "revoked", ...(viewerBasic && { viewer: viewerBasic }) };
  }
  if (row.status === "revoked" || row.status === "declined") {
    return { status: "revoked", ...(viewerBasic && { viewer: viewerBasic }) };
  }
  if (row.expiresAt <= now) {
    const [inviter] = await deps.memberProfiles([row.invitedBy]);
    return {
      status: "expired",
      inviterName: inviter?.name ?? "the Space Owner",
      ...(viewerBasic && { viewer: viewerBasic }),
    };
  }
  if (isViewerMember && viewerBasic) {
    return { status: "alreadyMember", space: previewSpace, viewer: viewerBasic };
  }

  const memberRows = await db
    .select({ accountId: spaceMemberships.accountId })
    .from(spaceMemberships)
    .where(eq(spaceMemberships.spaceId, row.spaceId))
    .orderBy(
      sql`${spaceMemberships.role} = 'owner' desc`,
      asc(spaceMemberships.joinedAt),
      asc(spaceMemberships.accountId),
    )
    .limit(PREVIEW_MEMBER_LIMIT);

  const profileList = await deps.memberProfiles([
    row.invitedBy,
    ...memberRows.map((member) => member.accountId),
  ]);
  const profilesById = new Map(profileList.map((profile) => [profile.id, profile]));
  const inviterName = profilesById.get(row.invitedBy)?.name ?? "Someone";
  const members = memberRows.flatMap((member) => {
    const profile = profilesById.get(member.accountId);
    return profile ? [{ name: profile.name }] : [];
  });

  const role = spaceInviteRoleSchema.parse(row.role);
  const viewer = await (async () => {
    if (!viewerAccountId || !viewerProfile) return undefined;
    const canJoin = await checkCanJoinSpace(db, deps.entitlement, viewerAccountId, role);
    const joinedSpaceName = canJoin
      ? undefined
      : await findJoinedMemberSpaceName(db, viewerAccountId);
    return {
      email: viewerProfile.email,
      name: viewerProfile.name,
      alreadyMember: false,
      emailMatches: normalizeInvitationEmail(viewerProfile.email) === row.email,
      canJoin,
      ...(joinedSpaceName !== undefined && { joinedSpaceName }),
    };
  })();

  return {
    status: "pending",
    invitationId: row.id,
    space: previewSpace,
    role,
    invitedEmail: row.email,
    inviterName,
    members,
    expiresAt: row.expiresAt,
    ...(viewer && { viewer }),
  };
}

/**
 * Public invitation preview by secret token (no sign-in required). When signed in, also evaluates whether the viewer
 * is already a member, whether their email matches the invited address, and whether their plan allows joining.
 */
export async function previewInvitation(
  db: SpacesDatabase,
  deps: Pick<InvitationStoreDeps, "memberProfiles" | "entitlement">,
  token: string,
  viewerAccountId: string | undefined,
  now: number,
): Promise<PreviewInvitationOutput> {
  const tokenHash = await hashInvitationToken(token);
  const [viewerProfile] = viewerAccountId ? await deps.memberProfiles([viewerAccountId]) : [];
  const [row] = await db
    .select({
      id: spaceInvitations.id,
      spaceId: spaceInvitations.spaceId,
      email: spaceInvitations.email,
      role: spaceInvitations.role,
      invitedBy: spaceInvitations.invitedBy,
      status: spaceInvitations.status,
      expiresAt: spaceInvitations.expiresAt,
    })
    .from(spaceInvitations)
    .where(eq(spaceInvitations.tokenHash, tokenHash));

  return buildInvitationPreview(db, deps, row, viewerAccountId, viewerProfile, now);
}

/**
 * Authenticated invitation preview by ID (used when opening IOSWorkspaceJoin from Inbox or push notification).
 * Succeeds only when the caller's verified email matches the invited address; returns undefined otherwise.
 */
export async function previewInvitationById(
  db: SpacesDatabase,
  deps: Pick<InvitationStoreDeps, "memberProfiles" | "entitlement">,
  invitationId: string,
  viewerAccountId: string,
  now: number,
): Promise<PreviewInvitationOutput | undefined> {
  const [viewerProfile] = await deps.memberProfiles([viewerAccountId]);
  if (!viewerProfile || !viewerProfile.emailVerified) return undefined;

  const [row] = await db
    .select({
      id: spaceInvitations.id,
      spaceId: spaceInvitations.spaceId,
      email: spaceInvitations.email,
      role: spaceInvitations.role,
      invitedBy: spaceInvitations.invitedBy,
      status: spaceInvitations.status,
      expiresAt: spaceInvitations.expiresAt,
    })
    .from(spaceInvitations)
    .where(eq(spaceInvitations.id, invitationId));

  if (!row || normalizeInvitationEmail(viewerProfile.email) !== row.email) return undefined;
  return buildInvitationPreview(db, deps, row, viewerAccountId, viewerProfile, now);
}

interface InvitationRecord {
  readonly id: string;
  readonly spaceId: string;
  readonly email: string;
  readonly role: string;
  readonly invitedBy: string;
  readonly status: string;
  readonly expiresAt: number;
  readonly acceptedBy: string | null;
}

/**
 * Resolves an invitation for `accept` or `decline` under ADR-0052's two proof rules:
 * - holding the secret email `token` allows any signed-in Account to respond;
 * - without a token, `invitationId` succeeds only when the Account's verified email matches the invited address.
 */
async function resolveAuthorizedInvitation(
  db: SpacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
  input: RespondInvitationInput,
): Promise<InvitationRecord | undefined> {
  if (input.token !== undefined) {
    const tokenHash = await hashInvitationToken(input.token);
    const [row] = await db
      .select({
        id: spaceInvitations.id,
        spaceId: spaceInvitations.spaceId,
        email: spaceInvitations.email,
        role: spaceInvitations.role,
        invitedBy: spaceInvitations.invitedBy,
        status: spaceInvitations.status,
        expiresAt: spaceInvitations.expiresAt,
        acceptedBy: spaceInvitations.acceptedBy,
      })
      .from(spaceInvitations)
      .where(eq(spaceInvitations.tokenHash, tokenHash));
    return row;
  }

  if (input.invitationId === undefined) return undefined;
  const [row] = await db
    .select({
      id: spaceInvitations.id,
      spaceId: spaceInvitations.spaceId,
      email: spaceInvitations.email,
      role: spaceInvitations.role,
      invitedBy: spaceInvitations.invitedBy,
      status: spaceInvitations.status,
      expiresAt: spaceInvitations.expiresAt,
      acceptedBy: spaceInvitations.acceptedBy,
    })
    .from(spaceInvitations)
    .where(eq(spaceInvitations.id, input.invitationId));
  if (!row) return undefined;

  const [caller] = await profiles([accountId]);
  if (!caller || !caller.emailVerified || normalizeInvitationEmail(caller.email) !== row.email) {
    return undefined;
  }
  return row;
}

/**
 * Accepts an invitation through `admitMember` (`via = 'invitation'`).
 * Expired, revoked, declined, and invitations accepted by another Account are refused; repeating `accept` by the
 * Account that already accepted it (and is still a member) is idempotent.
 */
export async function acceptInvitation(
  db: SpacesDatabase,
  deps: Pick<InvitationStoreDeps, "memberProfiles" | "entitlement">,
  write: WriteContext,
  input: RespondInvitationInput,
): Promise<
  { readonly ok: true; readonly output: AcceptInvitationOutput } | InvitationStoreRefusal
> {
  const row = await resolveAuthorizedInvitation(db, deps.memberProfiles, write.accountId, input);
  if (!row) return { ok: false, reason: "not_found" };

  const [liveSpace] = await db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.id, row.spaceId), isNull(spaces.deletedAt)));
  if (!liveSpace) return { ok: false, reason: "not_found" };

  const settled = await classifyInvitationState(db, row, write.accountId, write.now);
  if (settled) return settled;

  const role = spaceInviteRoleSchema.parse(row.role);
  const [callerProfile] = await deps.memberProfiles([write.accountId]);
  const admitted = await admitMember(db, {
    spaceId: row.spaceId,
    accountId: write.accountId,
    role,
    via: "invitation",
    invitedBy: row.invitedBy,
    now: write.now,
    accountNotDeleting: write.accountNotDeleting,
    entitlement: deps.entitlement,
    claimInvitationId: row.id,
    memberName: callerProfile?.name,
  });

  if (admitted.ok) {
    return {
      ok: true,
      output: { space: admitted.space, alreadyMember: admitted.alreadyMember },
    };
  }
  if (admitted.reason !== "invitation_race" && admitted.reason !== "access_request_race") {
    return { ok: false, reason: admitted.reason };
  }

  const [raced] = await db
    .select({
      id: spaceInvitations.id,
      spaceId: spaceInvitations.spaceId,
      email: spaceInvitations.email,
      role: spaceInvitations.role,
      invitedBy: spaceInvitations.invitedBy,
      status: spaceInvitations.status,
      expiresAt: spaceInvitations.expiresAt,
      acceptedBy: spaceInvitations.acceptedBy,
    })
    .from(spaceInvitations)
    .where(eq(spaceInvitations.id, row.id));
  if (!raced) return { ok: false, reason: "not_found" };
  return (
    (await classifyInvitationState(db, raced, write.accountId, write.now)) ?? {
      ok: false,
      reason: "invitation_revoked",
    }
  );
}

async function classifyInvitationState(
  db: SpacesDatabase,
  row: InvitationRecord,
  accountId: string,
  now: number,
): Promise<
  | { readonly ok: true; readonly output: AcceptInvitationOutput }
  | InvitationStoreRefusal
  | undefined
> {
  if (row.status === "revoked" || row.status === "declined") {
    return { ok: false, reason: "invitation_revoked" };
  }
  if (row.status === "accepted") {
    if (row.acceptedBy === accountId) {
      const existing = await findSpace(db, accountId, row.spaceId);
      if (existing) return { ok: true, output: { space: existing, alreadyMember: true } };
    }
    return { ok: false, reason: "invitation_already_accepted" };
  }
  if (row.expiresAt <= now) {
    return { ok: false, reason: "invitation_expired" };
  }
  return undefined;
}

/**
 * Declines a pending invitation silently (no email, notification, or membership event is sent to the inviter).
 * Idempotent when already declined.
 */
export async function declineInvitation(
  db: SpacesDatabase,
  profiles: MemberProfiles,
  write: WriteContext,
  input: RespondInvitationInput,
): Promise<{ readonly ok: true; readonly declined: true } | InvitationStoreRefusal> {
  const row = await resolveAuthorizedInvitation(db, profiles, write.accountId, input);
  if (!row) return { ok: false, reason: "not_found" };

  const [liveSpace] = await db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.id, row.spaceId), isNull(spaces.deletedAt)));
  if (!liveSpace) return { ok: false, reason: "not_found" };

  if (row.status === "declined") return { ok: true, declined: true };
  if (row.status === "revoked") return { ok: false, reason: "invitation_revoked" };
  if (row.status === "accepted") return { ok: false, reason: "invitation_already_accepted" };
  if (row.expiresAt <= write.now) return { ok: false, reason: "invitation_expired" };

  const [updated] = await db
    .update(spaceInvitations)
    .set({ status: "declined", respondedAt: write.now })
    .where(
      and(
        eq(spaceInvitations.id, row.id),
        eq(spaceInvitations.status, "pending"),
        gt(spaceInvitations.expiresAt, write.now),
        write.accountNotDeleting,
      ),
    )
    .returning({ id: spaceInvitations.id });

  if (updated) return { ok: true, declined: true };

  const [raced] = await db
    .select({ status: spaceInvitations.status, expiresAt: spaceInvitations.expiresAt })
    .from(spaceInvitations)
    .where(eq(spaceInvitations.id, row.id));
  if (!raced) return { ok: false, reason: "not_found" };
  if (raced.status === "declined") return { ok: true, declined: true };
  if (raced.status === "revoked") return { ok: false, reason: "invitation_revoked" };
  if (raced.status === "accepted") return { ok: false, reason: "invitation_already_accepted" };
  if (raced.expiresAt <= write.now) return { ok: false, reason: "invitation_expired" };
  return { ok: false, reason: "account_deleting" };
}
