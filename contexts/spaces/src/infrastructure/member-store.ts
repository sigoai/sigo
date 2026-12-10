import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";

import {
  alwaysAllowSpaceEntitlement,
  type SpaceEntitlement,
} from "../application/space-entitlement.ts";
import type { SpaceMembershipEffects } from "../application/space-membership-effects.ts";
import {
  FORMER_MEMBER_LABEL,
  spaceCollaboratorSchema,
  spaceMemberEventKindSchema,
  spaceMemberEventSchema,
  spaceMemberImpactSchema,
  spaceMemberViaSchema,
  spaceRoleSchema,
  type SpaceAuthor,
  type SpaceCollaborator,
  type SpaceMember,
  type SpaceMemberEvent,
  type SpaceMemberImpact,
  type SpaceRole,
} from "../contract.ts";
import { checkCanJoinSpace } from "./member-admission.ts";
import { spaceMemberEvents, spaceMemberships, spaces } from "./schema.ts";
import type { SpacesDatabase } from "./space-queries.ts";

// D1 reads of Space membership (ADR-0052): the member list every member can read, Owner-only membership history
// (last 20 events), member removal/demotion impact counts, and `Former member` author resolution. Names and emails
// come from the Accounts context through the `MemberProfiles` port, so this context never reads Account tables itself.

/** Maximum membership history events returned to the Owner (decision 0105). */
export const MEMBER_HISTORY_LIMIT = 20;

/** Name, email, and verification flag of Accounts, looked up by id; ids with no Account are left out. */
export type MemberProfiles = (accountIds: readonly string[]) => Promise<
  readonly {
    readonly id: string;
    readonly name: string;
    readonly email: string;
    readonly emailVerified: boolean;
  }[]
>;

/** Name, email, and verification flag of Accounts, looked up by email (case-insensitive); unknown emails are left out. */
export type MemberProfilesByEmails = (emails: readonly string[]) => Promise<
  readonly {
    readonly id: string;
    readonly name: string;
    readonly email: string;
    readonly emailVerified: boolean;
  }[]
>;

/** The requester's role in a live Space, or undefined for non-members, deleted Spaces, and unknown ids alike. */
export async function viewerRole(
  db: SpacesDatabase,
  accountId: string,
  spaceId: string,
): Promise<SpaceRole | undefined> {
  const [row] = await db
    .select({ role: spaceMemberships.role })
    .from(spaceMemberships)
    .innerJoin(spaces, eq(spaces.id, spaceMemberships.spaceId))
    .where(
      and(
        eq(spaceMemberships.spaceId, spaceId),
        eq(spaceMemberships.accountId, accountId),
        isNull(spaces.deletedAt),
      ),
    );
  return row ? spaceRoleSchema.parse(row.role) : undefined;
}

/**
 * Members of a live Space the requester belongs to, the Owner first and then by join time; undefined when the
 * requester is not a member. Only the Owner sees emails (decision 0105).
 */
export async function listSpaceMembers(
  db: SpacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
  spaceId: string,
  entitlement: SpaceEntitlement = alwaysAllowSpaceEntitlement,
): Promise<SpaceMember[] | undefined> {
  const viewer = await viewerRole(db, accountId, spaceId);
  if (!viewer) return undefined;
  const rows = await db
    .select({
      accountId: spaceMemberships.accountId,
      role: spaceMemberships.role,
      via: spaceMemberships.via,
      joinedAt: spaceMemberships.joinedAt,
    })
    .from(spaceMemberships)
    .where(eq(spaceMemberships.spaceId, spaceId))
    .orderBy(
      sql`${spaceMemberships.role} = 'owner' desc`,
      asc(spaceMemberships.joinedAt),
      asc(spaceMemberships.accountId),
    );
  const byId = new Map(
    (await profiles(rows.map((row) => row.accountId))).map((profile) => [profile.id, profile]),
  );
  const guestBlockedIds = new Set<string>();
  if (viewer === "owner" && entitlement.canJoin) {
    const guestIds = rows
      .filter((row) => row.role === "guest" && byId.has(row.accountId))
      .map((row) => row.accountId);
    const checks = await Promise.all(
      guestIds.map(async (guestId) => ({
        guestId,
        canJoin: await checkCanJoinSpace(db, entitlement, guestId, "member"),
      })),
    );
    for (const check of checks) {
      if (!check.canJoin) guestBlockedIds.add(check.guestId);
    }
  }
  return rows.flatMap((row) => {
    const profile = byId.get(row.accountId);
    // A membership whose Account is gone is mid-purge (Account deletion removes both); leave it out.
    if (!profile) return [];
    const role = spaceRoleSchema.parse(row.role);
    return [
      {
        accountId: row.accountId,
        name: profile.name,
        ...(viewer === "owner" && { email: profile.email }),
        role,
        via: spaceMemberViaSchema.parse(row.via),
        joinedAt: row.joinedAt,
        you: row.accountId === accountId,
        ...(role === "guest" &&
          guestBlockedIds.has(row.accountId) && { needsUpgradeForMember: true }),
      },
    ];
  });
}

/** Reads one active member row of `spaceId` formatted for `viewerAccountId` (Owner sees email). */
export async function findSpaceMember(
  db: SpacesDatabase,
  profiles: MemberProfiles,
  spaceId: string,
  targetAccountId: string,
  viewerAccountId: string,
  includeEmail: boolean,
): Promise<SpaceMember | undefined> {
  const [row] = await db
    .select({
      accountId: spaceMemberships.accountId,
      role: spaceMemberships.role,
      via: spaceMemberships.via,
      joinedAt: spaceMemberships.joinedAt,
    })
    .from(spaceMemberships)
    .where(
      and(eq(spaceMemberships.spaceId, spaceId), eq(spaceMemberships.accountId, targetAccountId)),
    );
  if (!row) return undefined;
  const [profile] = await profiles([row.accountId]);
  if (!profile) return undefined;
  return {
    accountId: row.accountId,
    name: profile.name,
    ...(includeEmail && { email: profile.email }),
    role: spaceRoleSchema.parse(row.role),
    via: spaceMemberViaSchema.parse(row.via),
    joinedAt: row.joinedAt,
    you: row.accountId === viewerAccountId,
  };
}

export type ListMemberEventsResult =
  | { readonly ok: true; readonly events: SpaceMemberEvent[] }
  | { readonly ok: false; readonly reason: "not_found" | "owner_only" };

/**
 * Last 20 membership history events of a live Space, newest first (ADR-0052, Owner only). Actor and subject names are
 * resolved from Account profiles; deleted Accounts fall back to `Former member`.
 */
export async function listSpaceMemberEvents(
  db: SpacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
  spaceId: string,
): Promise<ListMemberEventsResult> {
  const viewer = await viewerRole(db, accountId, spaceId);
  if (!viewer) return { ok: false, reason: "not_found" };
  if (viewer !== "owner") return { ok: false, reason: "owner_only" };

  const rows = await db
    .select({
      id: spaceMemberEvents.id,
      kind: spaceMemberEvents.kind,
      actorAccountId: spaceMemberEvents.actorAccountId,
      subjectAccountId: spaceMemberEvents.subjectAccountId,
      subjectEmail: spaceMemberEvents.subjectEmail,
      role: spaceMemberEvents.role,
      via: spaceMemberEvents.via,
      createdAt: spaceMemberEvents.createdAt,
    })
    .from(spaceMemberEvents)
    .where(eq(spaceMemberEvents.spaceId, spaceId))
    .orderBy(desc(spaceMemberEvents.createdAt), desc(spaceMemberEvents.id))
    .limit(MEMBER_HISTORY_LIMIT);

  const ids = [
    ...new Set(
      rows.flatMap((row) => [
        ...(row.actorAccountId ? [row.actorAccountId] : []),
        ...(row.subjectAccountId ? [row.subjectAccountId] : []),
      ]),
    ),
  ];
  const byId = new Map(
    (ids.length > 0 ? await profiles(ids) : []).map((profile) => [profile.id, profile.name]),
  );

  const events: SpaceMemberEvent[] = rows.flatMap((row) => {
    const parsedKind = spaceMemberEventKindSchema.safeParse(row.kind);
    if (!parsedKind.success) return [];
    const role = row.role ? spaceRoleSchema.parse(row.role) : null;
    const via = row.via ? spaceMemberViaSchema.parse(row.via) : null;
    return [
      spaceMemberEventSchema.parse({
        id: row.id,
        kind: parsedKind.data,
        actorAccountId: row.actorAccountId,
        actorName: row.actorAccountId
          ? (byId.get(row.actorAccountId) ?? FORMER_MEMBER_LABEL)
          : null,
        subjectAccountId: row.subjectAccountId,
        subjectName: row.subjectAccountId
          ? (byId.get(row.subjectAccountId) ?? FORMER_MEMBER_LABEL)
          : null,
        subjectEmail: row.subjectEmail,
        role,
        via,
        createdAt: row.createdAt,
      }),
    ];
  });
  return { ok: true, events };
}

export type ReadMemberImpactResult =
  | { readonly ok: true; readonly impact: SpaceMemberImpact }
  | { readonly ok: false; readonly reason: "not_found" | "owner_only" };

/**
 * Counts the consequences of removing or demoting `targetAccountId` in a live Space. The Owner may inspect any active
 * member; a Member or Guest may inspect only themselves (for the Leave Space confirmation).
 */
export async function readSpaceMemberImpact(
  db: SpacesDatabase,
  effects: SpaceMembershipEffects,
  viewerAccountId: string,
  spaceId: string,
  targetAccountId: string,
): Promise<ReadMemberImpactResult> {
  const viewer = await viewerRole(db, viewerAccountId, spaceId);
  if (!viewer) return { ok: false, reason: "not_found" };
  if (viewer !== "owner" && targetAccountId !== viewerAccountId) {
    return { ok: false, reason: "owner_only" };
  }
  const [target] = await db
    .select({ accountId: spaceMemberships.accountId })
    .from(spaceMemberships)
    .where(
      and(eq(spaceMemberships.spaceId, spaceId), eq(spaceMemberships.accountId, targetAccountId)),
    );
  if (!target) return { ok: false, reason: "not_found" };
  const impact = spaceMemberImpactSchema.parse(await effects.impact(db, spaceId, targetAccountId));
  return { ok: true, impact };
}

/**
 * Resolves author display names for comments and decisions in `spaceId` (ADR-0052): Accounts still in
 * `space_memberships` get their current name; Accounts no longer in `space_memberships` resolve to `Former member`.
 */
export async function resolveSpaceAuthors(
  db: SpacesDatabase,
  profiles: MemberProfiles,
  spaceId: string,
  accountIds: readonly string[],
): Promise<Map<string, SpaceAuthor>> {
  const uniqueIds = [...new Set(accountIds)];
  const result = new Map<string, SpaceAuthor>();
  if (uniqueIds.length === 0) return result;
  const activeRows = await db
    .select({ accountId: spaceMemberships.accountId })
    .from(spaceMemberships)
    .where(
      and(eq(spaceMemberships.spaceId, spaceId), inArray(spaceMemberships.accountId, uniqueIds)),
    );
  const activeIds = new Set(activeRows.map((row) => row.accountId));
  const activeProfiles =
    activeIds.size > 0
      ? new Map((await profiles([...activeIds])).map((profile) => [profile.id, profile.name]))
      : new Map<string, string>();
  for (const id of uniqueIds) {
    const name = activeIds.has(id) ? activeProfiles.get(id) : undefined;
    result.set(
      id,
      name !== undefined ? { name, former: false } : { name: FORMER_MEMBER_LABEL, former: true },
    );
  }
  return result;
}

/**
 * Distinct Accounts sharing at least one live Space owned by `accountId` (excluding `accountId`), sorted by name then
 * email. Restricting to owned live Spaces preserves Owner-only email visibility (`members.list` hides emails from
 * Members and Guests) while returning only `{ accountId, name, email }` so no Space names, ids, or roles are
 * disclosed (SIGO-587, ADR-0052).
 */
export async function listSpaceCollaborators(
  db: SpacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
): Promise<SpaceCollaborator[]> {
  const myOwnedLiveSpaces = db
    .select({ spaceId: spaceMemberships.spaceId })
    .from(spaceMemberships)
    .innerJoin(spaces, and(eq(spaces.id, spaceMemberships.spaceId), isNull(spaces.deletedAt)))
    .where(and(eq(spaceMemberships.accountId, accountId), eq(spaceMemberships.role, "owner")));

  const rows = await db
    .selectDistinct({ accountId: spaceMemberships.accountId })
    .from(spaceMemberships)
    .where(
      and(
        inArray(spaceMemberships.spaceId, myOwnedLiveSpaces),
        ne(spaceMemberships.accountId, accountId),
      ),
    );
  if (rows.length === 0) return [];

  const profileRows = await profiles(rows.map((row) => row.accountId));
  return profileRows
    .map((profile) =>
      spaceCollaboratorSchema.parse({
        accountId: profile.id,
        name: profile.name,
        email: profile.email,
      }),
    )
    .toSorted(
      (left, right) => left.name.localeCompare(right.name) || left.email.localeCompare(right.email),
    );
}
