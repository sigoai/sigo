import { and, eq, isNull, sql, type SQL } from "drizzle-orm";

import type { WorkspaceEntitlement } from "../application/workspace-entitlement.ts";
import { roleRefusal } from "../domain/workspace-roles.ts";
import { viewerRole, type MemberProfiles } from "./member-store.ts";
import { workspaces } from "./schema.ts";
import type { WorkspacesDatabase, WriteContext } from "./workspace-queries.ts";

// Shared Invite link vocabulary and Owner checks for both the Owner controls and the public preview
// and join paths.

export type BuildWorkspaceJoinUrl = (token: string) => string;

export interface InviteLinkStoreDeps {
  readonly memberProfiles: MemberProfiles;
  readonly entitlement: WorkspaceEntitlement;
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
    | "lark_verification_required"
    | "account_deleting";
};

export function isExpired(expiresAt: number | null, now: number): boolean {
  return expiresAt !== null && expiresAt <= now;
}

export async function isAccountEligible(
  db: WorkspacesDatabase,
  write: WriteContext,
): Promise<boolean> {
  const [row] = await db
    .select({ allowed: sql<number>`${write.accountNotDeleting}` })
    .from(sql`(select 1)`);
  return Boolean(row?.allowed);
}

export function liveOwnedWorkspaceExists(
  db: WorkspacesDatabase,
  workspaceId: string,
  ownerAccountId: string,
): SQL<boolean> {
  const query = db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.id, workspaceId),
        eq(workspaces.ownerAccountId, ownerAccountId),
        isNull(workspaces.deletedAt),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

export async function diagnoseOwnerWriteRefusal(
  db: WorkspacesDatabase,
  write: WriteContext,
  workspaceId: string,
): Promise<InviteLinkStoreRefusal> {
  if (!(await isAccountEligible(db, write))) return { ok: false, reason: "account_deleting" };
  const viewer = await viewerRole(db, write.accountId, workspaceId);
  if (!viewer) return { ok: false, reason: "not_found" };
  const denied = roleRefusal(viewer, "owner");
  if (denied) return { ok: false, reason: denied };
  return { ok: false, reason: "invite_link_invalid" };
}
