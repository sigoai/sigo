import { and, asc, eq, isNull, sql } from "drizzle-orm";

import {
  workspaceColorSchema,
  workspaceInviteRoleSchema,
  type JoinInviteLinkOutput,
  type PreviewInviteLinkOutput,
} from "../contract.ts";
import { hashInvitationToken } from "../domain/invitation-token.ts";
import {
  isExpired,
  type InviteLinkStoreDeps,
  type InviteLinkStoreRefusal,
} from "./invite-link-shared.ts";
import {
  admitMember,
  checkCanJoinWorkspace,
  findJoinedMemberWorkspaceName,
} from "./member-admission.ts";
import { workspaceInviteLinks, workspaceMemberships, workspaces } from "./schema.ts";
import { memberCount, type WorkspacesDatabase, type WriteContext } from "./workspace-queries.ts";

// Public Invite link paths by secret token: the preview shown before sign-in and the join that
// admits the signed-in Account.

const PREVIEW_MEMBER_LIMIT = 4;

/**
 * Public Invite link preview by secret token (no sign-in required, ADR-0052).
 * Unknown, disabled, rotated, expired, or deleted-Workspace tokens all return `linkOff` without leaking Workspace details.
 */
export async function previewInviteLink(
  db: WorkspacesDatabase,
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
      workspaceId: workspaceInviteLinks.workspaceId,
      enabled: workspaceInviteLinks.enabled,
      role: workspaceInviteLinks.role,
      expiresAt: workspaceInviteLinks.expiresAt,
      workspaceName: workspaces.name,
      workspaceColor: workspaces.color,
      memberCount,
    })
    .from(workspaceInviteLinks)
    .innerJoin(workspaces, eq(workspaces.id, workspaceInviteLinks.workspaceId))
    .where(and(eq(workspaceInviteLinks.tokenHash, tokenHash), isNull(workspaces.deletedAt)));

  if (!row || !row.enabled || isExpired(row.expiresAt, now)) {
    return {
      status: "linkOff",
      ...(viewerSummary && { viewer: viewerSummary }),
    };
  }

  const previewWorkspace = {
    id: row.workspaceId,
    name: row.workspaceName,
    color: workspaceColorSchema.parse(row.workspaceColor),
    memberCount: row.memberCount,
  };

  if (viewerAccountId && viewerSummary) {
    const [existingMember] = await db
      .select({ accountId: workspaceMemberships.accountId })
      .from(workspaceMemberships)
      .where(
        and(
          eq(workspaceMemberships.workspaceId, row.workspaceId),
          eq(workspaceMemberships.accountId, viewerAccountId),
        ),
      );
    if (existingMember) {
      return {
        status: "alreadyMember",
        workspace: previewWorkspace,
        viewer: viewerSummary,
      };
    }
  }

  const memberRows = await db
    .select({ accountId: workspaceMemberships.accountId })
    .from(workspaceMemberships)
    .where(eq(workspaceMemberships.workspaceId, row.workspaceId))
    .orderBy(
      sql`${workspaceMemberships.role} = 'owner' desc`,
      asc(workspaceMemberships.joinedAt),
      asc(workspaceMemberships.accountId),
    )
    .limit(PREVIEW_MEMBER_LIMIT);

  const profiles = await deps.memberProfiles(memberRows.map((member) => member.accountId));
  const profilesById = new Map(profiles.map((profile) => [profile.id, profile]));
  const members = memberRows.flatMap((member) => {
    const profile = profilesById.get(member.accountId);
    return profile ? [{ name: profile.name }] : [];
  });

  const role = workspaceInviteRoleSchema.parse(row.role);
  const viewer = await (async () => {
    if (!viewerAccountId || !viewerProfile) return undefined;
    const canJoin = await checkCanJoinWorkspace(db, deps.entitlement, viewerAccountId, role);
    const joinedWorkspaceName = canJoin
      ? undefined
      : await findJoinedMemberWorkspaceName(db, viewerAccountId);
    return {
      email: viewerProfile.email,
      name: viewerProfile.name,
      alreadyMember: false,
      canJoin,
      ...(joinedWorkspaceName !== undefined && { joinedWorkspaceName }),
    };
  })();

  return {
    status: "active",
    workspace: previewWorkspace,
    role,
    members,
    expiresAt: row.expiresAt,
    ...(viewer && { viewer }),
  };
}

/**
 * Admits the signed-in Account to a Workspace via its active Invite link (`via = 'link'`).
 * Refuses disabled, expired, rotated, or deleted-Workspace tokens with `invite_link_invalid`; repeating `join` while
 * the link is active is idempotent through `admitMember`.
 */
export async function joinByInviteLink(
  db: WorkspacesDatabase,
  deps: InviteLinkStoreDeps,
  write: WriteContext,
  token: string,
): Promise<{ readonly ok: true; readonly output: JoinInviteLinkOutput } | InviteLinkStoreRefusal> {
  const tokenHash = await hashInvitationToken(token);
  const [row] = await db
    .select({
      workspaceId: workspaceInviteLinks.workspaceId,
      enabled: workspaceInviteLinks.enabled,
      role: workspaceInviteLinks.role,
      expiresAt: workspaceInviteLinks.expiresAt,
    })
    .from(workspaceInviteLinks)
    .innerJoin(workspaces, eq(workspaces.id, workspaceInviteLinks.workspaceId))
    .where(and(eq(workspaceInviteLinks.tokenHash, tokenHash), isNull(workspaces.deletedAt)));

  if (!row || !row.enabled || isExpired(row.expiresAt, write.now)) {
    return { ok: false, reason: "invite_link_invalid" };
  }

  const role = workspaceInviteRoleSchema.parse(row.role);
  const admitted = await admitMember(db, {
    workspaceId: row.workspaceId,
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
      output: { workspace: admitted.workspace, alreadyMember: admitted.alreadyMember },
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
