import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";

import {
  alwaysAllowWorkspaceEntitlement,
  type WorkspaceEntitlement,
} from "../application/workspace-entitlement.ts";
import type { WorkspaceMembershipEffects } from "../application/workspace-membership-effects.ts";
import {
  FORMER_MEMBER_LABEL,
  workspaceCollaboratorSchema,
  workspaceMemberEventKindSchema,
  workspaceMemberEventSchema,
  workspaceMemberImpactSchema,
  workspaceMemberViaSchema,
  workspaceRoleSchema,
  type WorkspaceAuthor,
  type WorkspaceCollaborator,
  type WorkspaceMember,
  type WorkspaceMemberEvent,
  type WorkspaceMemberImpact,
  type WorkspaceRole,
} from "../contract.ts";
import { checkCanJoinWorkspace } from "./member-admission.ts";
import { workspaceMemberEvents, workspaceMemberships, workspaces } from "./schema.ts";
import type { WorkspacesDatabase } from "./workspace-queries.ts";

// D1 reads of Workspace membership (ADR-0052): the member list every member can read, Owner-only membership history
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

/** The requester's role in a live Workspace, or undefined for non-members, deleted Workspaces, and unknown ids alike. */
export async function viewerRole(
  db: WorkspacesDatabase,
  accountId: string,
  workspaceId: string,
): Promise<WorkspaceRole | undefined> {
  const [row] = await db
    .select({ role: workspaceMemberships.role })
    .from(workspaceMemberships)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMemberships.workspaceId))
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, accountId),
        eq(workspaceMemberships.paused, 0),
        isNull(workspaces.deletedAt),
      ),
    );
  return row ? workspaceRoleSchema.parse(row.role) : undefined;
}

/**
 * Members of a live Workspace the requester belongs to, the Owner first and then by join time; undefined when the
 * requester is not a member. Only the Owner sees emails (decision 0105).
 */
export async function listWorkspaceMembers(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
  workspaceId: string,
  entitlement: WorkspaceEntitlement = alwaysAllowWorkspaceEntitlement,
): Promise<WorkspaceMember[] | undefined> {
  const viewer = await viewerRole(db, accountId, workspaceId);
  if (!viewer) return undefined;
  const rows = await db
    .select({
      accountId: workspaceMemberships.accountId,
      role: workspaceMemberships.role,
      via: workspaceMemberships.via,
      joinedAt: workspaceMemberships.joinedAt,
    })
    .from(workspaceMemberships)
    .where(eq(workspaceMemberships.workspaceId, workspaceId))
    .orderBy(
      sql`${workspaceMemberships.role} = 'owner' desc`,
      asc(workspaceMemberships.joinedAt),
      asc(workspaceMemberships.accountId),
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
        canJoin: await checkCanJoinWorkspace(db, entitlement, guestId, "member"),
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
    const role = workspaceRoleSchema.parse(row.role);
    return [
      {
        accountId: row.accountId,
        name: profile.name,
        ...(viewer === "owner" && { email: profile.email }),
        role,
        via: workspaceMemberViaSchema.parse(row.via),
        joinedAt: row.joinedAt,
        you: row.accountId === accountId,
        ...(role === "guest" &&
          guestBlockedIds.has(row.accountId) && { needsUpgradeForMember: true }),
      },
    ];
  });
}

/** Reads one active member row of `workspaceId` formatted for `viewerAccountId` (Owner sees email). */
export async function findWorkspaceMember(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  workspaceId: string,
  targetAccountId: string,
  viewerAccountId: string,
  includeEmail: boolean,
): Promise<WorkspaceMember | undefined> {
  const [row] = await db
    .select({
      accountId: workspaceMemberships.accountId,
      role: workspaceMemberships.role,
      via: workspaceMemberships.via,
      joinedAt: workspaceMemberships.joinedAt,
    })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, targetAccountId),
      ),
    );
  if (!row) return undefined;
  const [profile] = await profiles([row.accountId]);
  if (!profile) return undefined;
  return {
    accountId: row.accountId,
    name: profile.name,
    ...(includeEmail && { email: profile.email }),
    role: workspaceRoleSchema.parse(row.role),
    via: workspaceMemberViaSchema.parse(row.via),
    joinedAt: row.joinedAt,
    you: row.accountId === viewerAccountId,
  };
}

export type ListMemberEventsResult =
  | { readonly ok: true; readonly events: WorkspaceMemberEvent[] }
  | { readonly ok: false; readonly reason: "not_found" | "owner_only" };

/**
 * Last 20 membership history events of a live Workspace, newest first (ADR-0052, Owner only). Actor and subject names are
 * resolved from Account profiles; deleted Accounts fall back to `Former member`.
 */
export async function listWorkspaceMemberEvents(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
  workspaceId: string,
): Promise<ListMemberEventsResult> {
  const viewer = await viewerRole(db, accountId, workspaceId);
  if (!viewer) return { ok: false, reason: "not_found" };
  if (viewer !== "owner") return { ok: false, reason: "owner_only" };

  const rows = await db
    .select({
      id: workspaceMemberEvents.id,
      kind: workspaceMemberEvents.kind,
      actorAccountId: workspaceMemberEvents.actorAccountId,
      subjectAccountId: workspaceMemberEvents.subjectAccountId,
      subjectEmail: workspaceMemberEvents.subjectEmail,
      role: workspaceMemberEvents.role,
      via: workspaceMemberEvents.via,
      createdAt: workspaceMemberEvents.createdAt,
    })
    .from(workspaceMemberEvents)
    .where(eq(workspaceMemberEvents.workspaceId, workspaceId))
    .orderBy(desc(workspaceMemberEvents.createdAt), desc(workspaceMemberEvents.id))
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

  const events: WorkspaceMemberEvent[] = rows.flatMap((row) => {
    const parsedKind = workspaceMemberEventKindSchema.safeParse(row.kind);
    if (!parsedKind.success) return [];
    const role = row.role ? workspaceRoleSchema.parse(row.role) : null;
    const via = row.via ? workspaceMemberViaSchema.parse(row.via) : null;
    return [
      workspaceMemberEventSchema.parse({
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
  | { readonly ok: true; readonly impact: WorkspaceMemberImpact }
  | { readonly ok: false; readonly reason: "not_found" | "owner_only" };

/**
 * Counts the consequences of removing or demoting `targetAccountId` in a live Workspace. The Owner may inspect any active
 * member; a Member or Guest may inspect only themselves (for the Leave Workspace confirmation).
 */
export async function readWorkspaceMemberImpact(
  db: WorkspacesDatabase,
  effects: WorkspaceMembershipEffects,
  viewerAccountId: string,
  workspaceId: string,
  targetAccountId: string,
): Promise<ReadMemberImpactResult> {
  const viewer = await viewerRole(db, viewerAccountId, workspaceId);
  if (!viewer) return { ok: false, reason: "not_found" };
  if (viewer !== "owner" && targetAccountId !== viewerAccountId) {
    return { ok: false, reason: "owner_only" };
  }
  const [target] = await db
    .select({ accountId: workspaceMemberships.accountId })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, targetAccountId),
      ),
    );
  if (!target) return { ok: false, reason: "not_found" };
  const impact = workspaceMemberImpactSchema.parse(
    await effects.impact(db, workspaceId, targetAccountId),
  );
  return { ok: true, impact };
}

/**
 * Resolves author display names for comments and decisions in `workspaceId` (ADR-0052): Accounts still in
 * `workspace_memberships` get their current name; Accounts no longer in `workspace_memberships` resolve to `Former member`.
 */
export async function resolveWorkspaceAuthors(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  workspaceId: string,
  accountIds: readonly string[],
): Promise<Map<string, WorkspaceAuthor>> {
  const uniqueIds = [...new Set(accountIds)];
  const result = new Map<string, WorkspaceAuthor>();
  if (uniqueIds.length === 0) return result;
  const activeRows = await db
    .select({ accountId: workspaceMemberships.accountId })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        inArray(workspaceMemberships.accountId, uniqueIds),
      ),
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
 * Distinct Accounts sharing at least one live Workspace owned by `accountId` (excluding `accountId`), sorted by name then
 * email. Restricting to owned live Workspaces preserves Owner-only email visibility (`members.list` hides emails from
 * Members and Guests) while returning only `{ accountId, name, email }` so no Workspace names, ids, or roles are
 * disclosed (SIGO-587, ADR-0052).
 */
export async function listWorkspaceCollaborators(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
  verify: (id: string) => Promise<unknown>,
): Promise<WorkspaceCollaborator[]> {
  const owned = await db
    .select({ workspaceId: workspaceMemberships.workspaceId })
    .from(workspaceMemberships)
    .innerJoin(
      workspaces,
      and(eq(workspaces.id, workspaceMemberships.workspaceId), isNull(workspaces.deletedAt)),
    )
    .where(
      and(eq(workspaceMemberships.accountId, accountId), eq(workspaceMemberships.role, "owner")),
    );

  const approvals = await Promise.all(owned.map((r) => verify(r.workspaceId)));
  const myOwnedLiveWorkspaces = owned.filter((_, i) => approvals[i]).map((r) => r.workspaceId);
  if (!myOwnedLiveWorkspaces.length) return [];
  const rows = await db
    .selectDistinct({ accountId: workspaceMemberships.accountId })
    .from(workspaceMemberships)
    .where(
      and(
        inArray(workspaceMemberships.workspaceId, myOwnedLiveWorkspaces),
        ne(workspaceMemberships.accountId, accountId),
      ),
    );
  if (rows.length === 0) return [];

  const profileRows = await profiles(rows.map((row) => row.accountId));
  return profileRows
    .map((profile) =>
      workspaceCollaboratorSchema.parse({
        accountId: profile.id,
        name: profile.name,
        email: profile.email,
      }),
    )
    .toSorted(
      (left, right) => left.name.localeCompare(right.name) || left.email.localeCompare(right.email),
    );
}
