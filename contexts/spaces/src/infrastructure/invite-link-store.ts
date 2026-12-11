import { and, asc, eq, isNull, sql, type SQL } from "drizzle-orm";

import type { SpaceEntitlement } from "../application/space-entitlement.ts";
import {
  inviteLinkExpiresAt,
  inviteLinkExpirySchema,
  spaceColorSchema,
  spaceInviteRoleSchema,
  type JoinInviteLinkOutput,
  type PreviewInviteLinkOutput,
  type SetSpaceInviteLinkInput,
  type SpaceInviteLink,
} from "../contract.ts";
import { generateInviteLinkToken, hashInvitationToken } from "../domain/invitation-token.ts";
import { roleRefusal } from "../domain/space-roles.ts";
import { admitMember, checkCanJoinSpace, findJoinedMemberSpaceName } from "./member-admission.ts";
import { viewerRole, type MemberProfiles } from "./member-store.ts";
import { spaceInviteLinks, spaceMemberships, spaces } from "./schema.ts";
import { memberCount, type SpacesDatabase, type WriteContext } from "./space-queries.ts";

// D1 reads and writes for reusable Space Invite links (ADR-0052, SIGO-588).
// At most one link exists per Space (`space_id` PK); only the SHA-256 `token_hash` is persisted in D1.

const PREVIEW_MEMBER_LIMIT = 4;

export type BuildSpaceJoinUrl = (token: string) => string;

export interface InviteLinkStoreDeps {
  readonly memberProfiles: MemberProfiles;
  readonly entitlement: SpaceEntitlement;
}

export type InviteLinkStoreRefusal = {
  readonly ok: false;
  readonly reason:
    | "not_found"
    | "owner_only"
    | "guest_read_only"
    | "member_limit_reached"
    | "join_limit_reached"
    | "invite_link_invalid"
    | "account_deleting";
};

function isExpired(expiresAt: number | null, now: number): boolean {
  return expiresAt !== null && expiresAt <= now;
}

async function isAccountEligible(db: SpacesDatabase, write: WriteContext): Promise<boolean> {
  const [row] = await db
    .select({ allowed: sql<number>`${write.accountNotDeleting}` })
    .from(sql`(select 1)`);
  return Boolean(row?.allowed);
}

function liveOwnedSpaceExists(
  db: SpacesDatabase,
  spaceId: string,
  ownerAccountId: string,
): SQL<boolean> {
  const query = db
    .select({ id: spaces.id })
    .from(spaces)
    .where(
      and(
        eq(spaces.id, spaceId),
        eq(spaces.ownerAccountId, ownerAccountId),
        isNull(spaces.deletedAt),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

async function diagnoseOwnerWriteRefusal(
  db: SpacesDatabase,
  write: WriteContext,
  spaceId: string,
): Promise<InviteLinkStoreRefusal> {
  if (!(await isAccountEligible(db, write))) return { ok: false, reason: "account_deleting" };
  const viewer = await viewerRole(db, write.accountId, spaceId);
  if (!viewer) return { ok: false, reason: "not_found" };
  const denied = roleRefusal(viewer, "owner");
  if (denied) return { ok: false, reason: denied };
  return { ok: false, reason: "invite_link_invalid" };
}

/** Reads the Space's Invite link settings (Owner only). An expired row is reported as disabled. */
export async function getSpaceInviteLink(
  db: SpacesDatabase,
  accountId: string,
  spaceId: string,
  now: number,
): Promise<{ readonly ok: true; readonly link: SpaceInviteLink } | InviteLinkStoreRefusal> {
  const viewer = await viewerRole(db, accountId, spaceId);
  if (!viewer) return { ok: false, reason: "not_found" };
  if (viewer !== "owner") return { ok: false, reason: "owner_only" };

  const [row] = await db
    .select({
      enabled: spaceInviteLinks.enabled,
      role: spaceInviteLinks.role,
      expires: spaceInviteLinks.expires,
      expiresAt: spaceInviteLinks.expiresAt,
      createdAt: spaceInviteLinks.createdAt,
      updatedAt: spaceInviteLinks.updatedAt,
    })
    .from(spaceInviteLinks)
    .where(eq(spaceInviteLinks.spaceId, spaceId));

  if (!row || !row.enabled || isExpired(row.expiresAt, now)) {
    return { ok: true, link: { enabled: false } };
  }

  return {
    ok: true,
    link: {
      enabled: true,
      role: spaceInviteRoleSchema.parse(row.role),
      expires: inviteLinkExpirySchema.parse(row.expires),
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    },
  };
}

/**
 * Turns a Space's Invite link on or off, or updates its role and expiry while active (Owner only).
 * Turning off sets `enabled = false` so preview and join stop working immediately while still letting Request access
 * resolve the Space. Updating role or expiry while already active keeps the existing `token_hash`; turning on from
 * off/expired mints a fresh 32-byte random token.
 */
export async function setSpaceInviteLink(
  db: SpacesDatabase,
  write: WriteContext,
  input: SetSpaceInviteLinkInput,
  buildJoinUrl?: BuildSpaceJoinUrl,
): Promise<{ readonly ok: true; readonly link: SpaceInviteLink } | InviteLinkStoreRefusal> {
  const viewer = await viewerRole(db, write.accountId, input.id);
  if (!viewer) return { ok: false, reason: "not_found" };
  const denied = roleRefusal(viewer, "owner");
  if (denied) return { ok: false, reason: denied };
  if (!(await isAccountEligible(db, write))) return { ok: false, reason: "account_deleting" };

  const spaceLiveOwned = liveOwnedSpaceExists(db, input.id, write.accountId);

  if (!input.enabled) {
    const [, diagnosticRows] = await db.batch([
      db
        .update(spaceInviteLinks)
        .set({ enabled: false, updatedAt: write.now })
        .where(
          and(eq(spaceInviteLinks.spaceId, input.id), spaceLiveOwned, write.accountNotDeleting),
        ),
      db
        .select({
          liveOwned: sql<number>`${spaceLiveOwned}`,
          allowed: sql<number>`${write.accountNotDeleting}`,
        })
        .from(sql`(select 1)`),
    ]);
    const [state] = diagnosticRows;
    if (!state?.allowed) return { ok: false, reason: "account_deleting" };
    if (!state.liveOwned) return diagnoseOwnerWriteRefusal(db, write, input.id);
    return { ok: true, link: { enabled: false } };
  }

  const [existing] = await db
    .select({
      enabled: spaceInviteLinks.enabled,
      role: spaceInviteLinks.role,
      expires: spaceInviteLinks.expires,
      expiresAt: spaceInviteLinks.expiresAt,
      createdAt: spaceInviteLinks.createdAt,
    })
    .from(spaceInviteLinks)
    .where(eq(spaceInviteLinks.spaceId, input.id));

  if (existing && existing.enabled && !isExpired(existing.expiresAt, write.now)) {
    const nextRole = input.role ?? spaceInviteRoleSchema.parse(existing.role);
    const nextExpires = input.expires ?? inviteLinkExpirySchema.parse(existing.expires);
    const nextExpiresAt =
      input.expires !== undefined
        ? inviteLinkExpiresAt(nextExpires, write.now)
        : existing.expiresAt;

    const updated = await db
      .update(spaceInviteLinks)
      .set({
        role: nextRole,
        expires: nextExpires,
        expiresAt: nextExpiresAt,
        updatedAt: write.now,
      })
      .where(
        and(
          eq(spaceInviteLinks.spaceId, input.id),
          eq(spaceInviteLinks.enabled, true),
          spaceLiveOwned,
          write.accountNotDeleting,
        ),
      )
      .returning({ spaceId: spaceInviteLinks.spaceId });
    if (updated.length === 0) return diagnoseOwnerWriteRefusal(db, write, input.id);

    return {
      ok: true,
      link: {
        enabled: true,
        role: nextRole,
        expires: nextExpires,
        expiresAt: nextExpiresAt,
        createdAt: existing.createdAt,
        updatedAt: write.now,
      },
    };
  }

  const nextRole = input.role ?? "member";
  const nextExpires = input.expires ?? "never";
  const nextExpiresAt = inviteLinkExpiresAt(nextExpires, write.now);
  const token = generateInviteLinkToken();
  const tokenHash = await hashInvitationToken(token);

  const activateExisting = () =>
    db
      .update(spaceInviteLinks)
      .set({
        tokenHash,
        enabled: true,
        role: nextRole,
        expires: nextExpires,
        expiresAt: nextExpiresAt,
        createdBy: write.accountId,
        createdAt: write.now,
        updatedAt: write.now,
      })
      .where(and(eq(spaceInviteLinks.spaceId, input.id), spaceLiveOwned, write.accountNotDeleting))
      .returning({ spaceId: spaceInviteLinks.spaceId });

  if (existing) {
    const updated = await activateExisting();
    if (updated.length === 0) return diagnoseOwnerWriteRefusal(db, write, input.id);
  } else {
    const inserted = await db
      .insert(spaceInviteLinks)
      .select(
        db
          .select({
            spaceId: sql`${input.id}`.as("space_id"),
            tokenHash: sql`${tokenHash}`.as("token_hash"),
            enabled: sql`1`.as("enabled"),
            role: sql`${nextRole}`.as("role"),
            expires: sql`${nextExpires}`.as("expires"),
            expiresAt: sql`${nextExpiresAt}`.as("expires_at"),
            createdBy: sql`${write.accountId}`.as("created_by"),
            createdAt: sql`${write.now}`.as("created_at"),
            updatedAt: sql`${write.now}`.as("updated_at"),
          })
          .from(sql`(select 1)`)
          .where(and(spaceLiveOwned, write.accountNotDeleting)),
      )
      .onConflictDoNothing({ target: spaceInviteLinks.spaceId })
      .returning({ spaceId: spaceInviteLinks.spaceId });
    if (inserted.length === 0) {
      const updated = await activateExisting();
      if (updated.length === 0) return diagnoseOwnerWriteRefusal(db, write, input.id);
    }
  }

  return {
    ok: true,
    link: {
      enabled: true,
      role: nextRole,
      expires: nextExpires,
      expiresAt: nextExpiresAt,
      createdAt: write.now,
      updatedAt: write.now,
      token,
      ...(buildJoinUrl && { url: buildJoinUrl(token) }),
    },
  };
}

/**
 * Rotates the token of an active Invite link so the previous token stops working immediately (Owner only).
 * Preserves the configured role and expiry preset (restarting the expiry countdown from `now`).
 */
export async function resetSpaceInviteLink(
  db: SpacesDatabase,
  write: WriteContext,
  spaceId: string,
  buildJoinUrl?: BuildSpaceJoinUrl,
): Promise<{ readonly ok: true; readonly link: SpaceInviteLink } | InviteLinkStoreRefusal> {
  const viewer = await viewerRole(db, write.accountId, spaceId);
  if (!viewer) return { ok: false, reason: "not_found" };
  const denied = roleRefusal(viewer, "owner");
  if (denied) return { ok: false, reason: denied };
  if (!(await isAccountEligible(db, write))) return { ok: false, reason: "account_deleting" };

  const [existing] = await db
    .select({
      enabled: spaceInviteLinks.enabled,
      role: spaceInviteLinks.role,
      expires: spaceInviteLinks.expires,
      expiresAt: spaceInviteLinks.expiresAt,
      createdAt: spaceInviteLinks.createdAt,
    })
    .from(spaceInviteLinks)
    .where(eq(spaceInviteLinks.spaceId, spaceId));

  if (!existing || !existing.enabled || isExpired(existing.expiresAt, write.now)) {
    return { ok: false, reason: "invite_link_invalid" };
  }

  const role = spaceInviteRoleSchema.parse(existing.role);
  const expires = inviteLinkExpirySchema.parse(existing.expires);
  const nextExpiresAt = inviteLinkExpiresAt(expires, write.now);
  const token = generateInviteLinkToken();
  const tokenHash = await hashInvitationToken(token);
  const spaceLiveOwned = liveOwnedSpaceExists(db, spaceId, write.accountId);

  const updated = await db
    .update(spaceInviteLinks)
    .set({
      tokenHash,
      expiresAt: nextExpiresAt,
      updatedAt: write.now,
    })
    .where(
      and(
        eq(spaceInviteLinks.spaceId, spaceId),
        eq(spaceInviteLinks.enabled, true),
        spaceLiveOwned,
        write.accountNotDeleting,
      ),
    )
    .returning({ spaceId: spaceInviteLinks.spaceId });
  if (updated.length === 0) return diagnoseOwnerWriteRefusal(db, write, spaceId);

  return {
    ok: true,
    link: {
      enabled: true,
      role,
      expires,
      expiresAt: nextExpiresAt,
      createdAt: existing.createdAt,
      updatedAt: write.now,
      token,
      ...(buildJoinUrl && { url: buildJoinUrl(token) }),
    },
  };
}

/**
 * Public Invite link preview by secret token (no sign-in required, ADR-0052).
 * Unknown, disabled, rotated, expired, or deleted-Space tokens all return `linkOff` without leaking Space details.
 */
export async function previewInviteLink(
  db: SpacesDatabase,
  deps: InviteLinkStoreDeps,
  token: string,
  viewerAccountId: string | undefined,
  now: number,
): Promise<PreviewInviteLinkOutput> {
  const viewerProfile = viewerAccountId
    ? (await deps.memberProfiles([viewerAccountId]))[0]
    : undefined;
  const viewerSummary = viewerProfile
    ? { email: viewerProfile.email, name: viewerProfile.name }
    : undefined;

  const tokenHash = await hashInvitationToken(token);
  const [row] = await db
    .select({
      spaceId: spaceInviteLinks.spaceId,
      enabled: spaceInviteLinks.enabled,
      role: spaceInviteLinks.role,
      expiresAt: spaceInviteLinks.expiresAt,
      spaceName: spaces.name,
      spaceColor: spaces.color,
      memberCount,
    })
    .from(spaceInviteLinks)
    .innerJoin(spaces, eq(spaces.id, spaceInviteLinks.spaceId))
    .where(and(eq(spaceInviteLinks.tokenHash, tokenHash), isNull(spaces.deletedAt)));

  if (!row || !row.enabled || isExpired(row.expiresAt, now)) {
    return {
      status: "linkOff",
      ...(viewerSummary && { viewer: viewerSummary }),
    };
  }

  const previewSpace = {
    id: row.spaceId,
    name: row.spaceName,
    color: spaceColorSchema.parse(row.spaceColor),
    memberCount: row.memberCount,
  };

  if (viewerAccountId && viewerSummary) {
    const [existingMember] = await db
      .select({ accountId: spaceMemberships.accountId })
      .from(spaceMemberships)
      .where(
        and(
          eq(spaceMemberships.spaceId, row.spaceId),
          eq(spaceMemberships.accountId, viewerAccountId),
        ),
      );
    if (existingMember) {
      return {
        status: "alreadyMember",
        space: previewSpace,
        viewer: viewerSummary,
      };
    }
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

  const profiles = await deps.memberProfiles(memberRows.map((member) => member.accountId));
  const profilesById = new Map(profiles.map((profile) => [profile.id, profile]));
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
      canJoin,
      ...(joinedSpaceName !== undefined && { joinedSpaceName }),
    };
  })();

  return {
    status: "active",
    space: previewSpace,
    role,
    members,
    expiresAt: row.expiresAt,
    ...(viewer && { viewer }),
  };
}

/**
 * Admits the signed-in Account to a Space via its active Invite link (`via = 'link'`).
 * Refuses disabled, expired, rotated, or deleted-Space tokens with `invite_link_invalid`; repeating `join` while
 * the link is active is idempotent through `admitMember`.
 */
export async function joinByInviteLink(
  db: SpacesDatabase,
  deps: InviteLinkStoreDeps,
  write: WriteContext,
  token: string,
): Promise<{ readonly ok: true; readonly output: JoinInviteLinkOutput } | InviteLinkStoreRefusal> {
  const tokenHash = await hashInvitationToken(token);
  const [row] = await db
    .select({
      spaceId: spaceInviteLinks.spaceId,
      enabled: spaceInviteLinks.enabled,
      role: spaceInviteLinks.role,
      expiresAt: spaceInviteLinks.expiresAt,
    })
    .from(spaceInviteLinks)
    .innerJoin(spaces, eq(spaces.id, spaceInviteLinks.spaceId))
    .where(and(eq(spaceInviteLinks.tokenHash, tokenHash), isNull(spaces.deletedAt)));

  if (!row || !row.enabled || isExpired(row.expiresAt, write.now)) {
    return { ok: false, reason: "invite_link_invalid" };
  }

  const role = spaceInviteRoleSchema.parse(row.role);
  const admitted = await admitMember(db, {
    spaceId: row.spaceId,
    accountId: write.accountId,
    role,
    via: "link",
    invitedBy: null,
    now: write.now,
    accountNotDeleting: write.accountNotDeleting,
    entitlement: deps.entitlement,
  });

  if (admitted.ok) {
    return {
      ok: true,
      output: { space: admitted.space, alreadyMember: admitted.alreadyMember },
    };
  }
  if (
    admitted.reason === "not_found" ||
    admitted.reason === "invitation_race" ||
    admitted.reason === "access_request_race"
  ) {
    return { ok: false, reason: "invite_link_invalid" };
  }
  return { ok: false, reason: admitted.reason };
}
