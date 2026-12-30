import { and, eq, isNull, type SQL } from "drizzle-orm";

import type { WorkspaceEntitlement } from "../application/workspace-entitlement.ts";
import { workspaceRoleSchema, type AccessRequestTarget, type WorkspaceRole } from "../contract.ts";
import { hashInvitationToken } from "../domain/invitation-token.ts";
import { roleCanInvite } from "../domain/workspace-roles.ts";
import type { MemberProfiles } from "./member-store.ts";
import {
  workspaceInvitations,
  workspaceInviteLinks,
  workspaceMemberships,
  workspaces,
} from "./schema.ts";
import type { WorkspacesDatabase } from "./workspace-queries.ts";

// Shared Access request vocabulary and lookups: the refusal shape every store call returns, and the
// non-disclosing resource and approver checks.

export interface AccessRequestStoreDeps {
  readonly memberProfiles: MemberProfiles;
  readonly entitlement: WorkspaceEntitlement;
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
    | "lark_verification_required"
    | "account_deleting";
};

export interface ApproverWorkspaceAccess {
  readonly role: WorkspaceRole;
  readonly workspaceName: string;
  readonly workspaceColor: string;
}

/** Verifies the Account belongs to a live Workspace and has permission to approve/decline Access requests. */
export async function checkApproveAccess(
  db: WorkspacesDatabase,
  accountId: string,
  workspaceId: string,
): Promise<
  { readonly ok: true; readonly access: ApproverWorkspaceAccess } | AccessRequestStoreRefusal
> {
  const [row] = await db
    .select({
      role: workspaceMemberships.role,
      membersCanInvite: workspaces.membersCanInvite,
      workspaceName: workspaces.name,
      workspaceColor: workspaces.color,
    })
    .from(workspaces)
    .innerJoin(
      workspaceMemberships,
      and(
        eq(workspaceMemberships.workspaceId, workspaces.id),
        eq(workspaceMemberships.accountId, accountId),
      ),
    )
    .where(and(eq(workspaces.id, workspaceId), isNull(workspaces.deletedAt)));
  if (!row) return { ok: false, reason: "not_found" };
  const role = workspaceRoleSchema.parse(row.role);
  if (role === "guest") return { ok: false, reason: "guest_read_only" };
  if (!roleCanInvite(role, row.membersCanInvite)) return { ok: false, reason: "owner_only" };
  return {
    ok: true,
    access: { role, workspaceName: row.workspaceName, workspaceColor: row.workspaceColor },
  };
}

/**
 * Resolves a resource reference (`workspace`, `task`, `page`, `design`, expired/revoked `invitation`, or disabled/expired
 * `inviteLink` token) to a live Workspace id without returning any Workspace metadata.
 */
export async function resolveTargetWorkspaceId(
  db: WorkspacesDatabase,
  target: AccessRequestTarget,
): Promise<string | undefined> {
  if (target.kind === "invitation") {
    const tokenHash = await hashInvitationToken(target.token);
    const [row] = await db
      .select({ workspaceId: workspaces.id })
      .from(workspaceInvitations)
      .innerJoin(workspaces, eq(workspaces.id, workspaceInvitations.workspaceId))
      .where(and(eq(workspaceInvitations.tokenHash, tokenHash), isNull(workspaces.deletedAt)));
    return row?.workspaceId;
  }
  if (target.kind === "inviteLink") {
    const tokenHash = await hashInvitationToken(target.token);
    const [row] = await db
      .select({ workspaceId: workspaces.id })
      .from(workspaceInviteLinks)
      .innerJoin(workspaces, eq(workspaces.id, workspaceInviteLinks.workspaceId))
      .where(and(eq(workspaceInviteLinks.tokenHash, tokenHash), isNull(workspaces.deletedAt)));
    return row?.workspaceId;
  }
  const [row] = await db
    .select({ workspaceId: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.id, target.workspaceId), isNull(workspaces.deletedAt)));
  return row?.workspaceId;
}
