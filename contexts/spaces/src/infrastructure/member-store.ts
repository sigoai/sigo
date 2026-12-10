import { and, asc, eq, isNull, sql } from "drizzle-orm";

import {
  spaceMemberViaSchema,
  spaceRoleSchema,
  type SpaceMember,
  type SpaceRole,
} from "../contract.ts";
import { spaceMemberships, spaces } from "./schema.ts";
import type { SpacesDatabase } from "./space-queries.ts";

// D1 reads of Space membership (ADR-0052): the member list every member can read. Names and emails come from the
// Accounts context through the `MemberProfiles` port, so this context never reads Account tables itself.

/** Name, email, and verification flag of Accounts, looked up by id; ids with no Account are left out. */
export type MemberProfiles = (accountIds: readonly string[]) => Promise<
  readonly {
    readonly id: string;
    readonly name: string;
    readonly email: string;
    readonly emailVerified: boolean;
  }[]
>;

/** The requester's role in a live Space, or undefined for non-members, deleted Spaces, and unknown ids alike. */
async function viewerRole(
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
  return rows.flatMap((row) => {
    const profile = byId.get(row.accountId);
    // A membership whose Account is gone is mid-purge (Account deletion removes both); leave it out.
    if (!profile) return [];
    return [
      {
        accountId: row.accountId,
        name: profile.name,
        ...(viewer === "owner" && { email: profile.email }),
        role: spaceRoleSchema.parse(row.role),
        via: spaceMemberViaSchema.parse(row.via),
        joinedAt: row.joinedAt,
        you: row.accountId === accountId,
      },
    ];
  });
}
