import { and, asc, count, eq, isNull, ne } from "drizzle-orm";

import type { WorkspaceEntitlement } from "../application/workspace-entitlement.ts";
import { MAX_WORKSPACES_PER_OWNER, type WorkspaceInviteRole } from "../contract.ts";
import { workspaceMemberships, workspaces } from "./schema.ts";
import type { WorkspacesDatabase } from "./workspace-queries.ts";

// Ownership and join quotas (ADR-0052): how many Workspaces one Account may own and join as a
// Member, and the copy for upgrade prompts.

/** Counts live (not deleted) Workspaces owned by `accountId` (ADR-0052). */
export async function countOwnedWorkspaces(
  db: WorkspacesDatabase,
  accountId: string,
): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(workspaces)
    .where(and(eq(workspaces.ownerAccountId, accountId), isNull(workspaces.deletedAt)));
  return row?.value ?? 0;
}

/**
 * Checks whether `entitlement` allows `accountId` to own another live Workspace (creating, restoring, or accepting an
 * ownership transfer). Enforces the operational cap (`MAX_WORKSPACES_PER_OWNER`) alongside `entitlement.canOwnWorkspace`.
 */
export async function checkCanOwnWorkspace(
  db: WorkspacesDatabase,
  entitlement: WorkspaceEntitlement,
  accountId: string,
  ownedCount?: number,
): Promise<boolean> {
  const countOwned = ownedCount ?? (await countOwnedWorkspaces(db, accountId));
  if (countOwned >= MAX_WORKSPACES_PER_OWNER) return false;
  if (!entitlement.canOwnWorkspace) return true;
  return entitlement.canOwnWorkspace(accountId, countOwned);
}

/**
 * Counts live Workspaces the Account has joined as a `member` that it does not own (ADR-0052).
 * Owned Workspaces use a separate quota, and Guest memberships are never limited.
 */
export async function countJoinedMemberWorkspaces(
  db: WorkspacesDatabase,
  accountId: string,
): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(workspaceMemberships)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMemberships.workspaceId))
    .where(
      and(
        eq(workspaceMemberships.accountId, accountId),
        eq(workspaceMemberships.role, "member"),
        ne(workspaces.ownerAccountId, accountId),
        isNull(workspaces.deletedAt),
      ),
    );
  return row?.value ?? 0;
}

/**
 * Name of the oldest live Workspace `accountId` has joined as a non-owned `member`, for `/join` upgrade copy
 * (`You're already a member of <Workspace>. On Free, you can join one other Workspace as a Member.`).
 */
export async function findJoinedMemberWorkspaceName(
  db: WorkspacesDatabase,
  accountId: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ name: workspaces.name })
    .from(workspaceMemberships)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMemberships.workspaceId))
    .where(
      and(
        eq(workspaceMemberships.accountId, accountId),
        eq(workspaceMemberships.role, "member"),
        ne(workspaces.ownerAccountId, accountId),
        isNull(workspaces.deletedAt),
      ),
    )
    .orderBy(asc(workspaceMemberships.joinedAt), asc(workspaces.id))
    .limit(1);
  return row?.name;
}

/** Checks whether `entitlement` allows `accountId` to join a Workspace as `role`. Guests are always allowed. */
export async function checkCanJoinWorkspace(
  db: WorkspacesDatabase,
  entitlement: WorkspaceEntitlement,
  accountId: string,
  role: WorkspaceInviteRole,
): Promise<boolean> {
  if (role === "guest" || !entitlement.canJoin) return true;
  const joinedCount = await countJoinedMemberWorkspaces(db, accountId);
  return entitlement.canJoin(accountId, role, joinedCount);
}
