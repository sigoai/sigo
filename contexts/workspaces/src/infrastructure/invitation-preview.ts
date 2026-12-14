import { and, asc, eq, isNull, sql } from "drizzle-orm";

import {
  workspaceColorSchema,
  workspaceInviteRoleSchema,
  type PreviewInvitationOutput,
} from "../contract.ts";
import { hashInvitationToken, normalizeInvitationEmail } from "../domain/invitation-token.ts";
import type { InvitationStoreDeps } from "./invitation-store-types.ts";
import { checkCanJoinWorkspace, findJoinedMemberWorkspaceName } from "./member-admission.ts";
import { workspaceInvitations, workspaceMemberships, workspaces } from "./schema.ts";
import { memberCount, type WorkspacesDatabase } from "./workspace-queries.ts";

// Public and authenticated invitation previews: non-disclosing states before sign-in, and the
// Viewer's eligibility when signed in.

const PREVIEW_MEMBER_LIMIT = 4;

export interface InvitationPreviewRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly email: string;
  readonly role: string;
  readonly invitedBy: string;
  readonly status: string;
  readonly expiresAt: number;
}

export interface PreviewViewerProfile {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly emailVerified: boolean;
}

async function buildInvitationPreview(
  db: WorkspacesDatabase,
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

  const [workspaceRow] = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      color: workspaces.color,
      memberCount,
    })
    .from(workspaces)
    .where(and(eq(workspaces.id, row.workspaceId), isNull(workspaces.deletedAt)));

  if (!workspaceRow) return { status: "revoked", ...(viewerBasic && { viewer: viewerBasic }) };

  const previewWorkspace = {
    id: workspaceRow.id,
    name: workspaceRow.name,
    color: workspaceColorSchema.parse(workspaceRow.color),
    memberCount: workspaceRow.memberCount,
  };

  const viewerMembership = viewerAccountId
    ? await db
        .select({ role: workspaceMemberships.role })
        .from(workspaceMemberships)
        .where(
          and(
            eq(workspaceMemberships.workspaceId, row.workspaceId),
            eq(workspaceMemberships.accountId, viewerAccountId),
          ),
        )
    : [];
  const isViewerMember = viewerMembership.length > 0;

  if (row.status === "accepted") {
    if (isViewerMember && viewerBasic) {
      return { status: "alreadyMember", workspace: previewWorkspace, viewer: viewerBasic };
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
      inviterName: inviter?.name ?? "the Workspace Owner",
      ...(viewerBasic && { viewer: viewerBasic }),
    };
  }
  if (isViewerMember && viewerBasic) {
    return { status: "alreadyMember", workspace: previewWorkspace, viewer: viewerBasic };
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
      emailMatches: normalizeInvitationEmail(viewerProfile.email) === row.email,
      canJoin,
      ...(joinedWorkspaceName !== undefined && { joinedWorkspaceName }),
    };
  })();

  return {
    status: "pending",
    invitationId: row.id,
    workspace: previewWorkspace,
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
  db: WorkspacesDatabase,
  deps: Pick<InvitationStoreDeps, "memberProfiles" | "entitlement">,
  token: string,
  viewerAccountId: string | undefined,
  now: number,
): Promise<PreviewInvitationOutput> {
  const tokenHash = await hashInvitationToken(token);
  const [viewerProfile] = viewerAccountId ? await deps.memberProfiles([viewerAccountId]) : [];
  const [row] = await db
    .select({
      id: workspaceInvitations.id,
      workspaceId: workspaceInvitations.workspaceId,
      email: workspaceInvitations.email,
      role: workspaceInvitations.role,
      invitedBy: workspaceInvitations.invitedBy,
      status: workspaceInvitations.status,
      expiresAt: workspaceInvitations.expiresAt,
    })
    .from(workspaceInvitations)
    .where(eq(workspaceInvitations.tokenHash, tokenHash));

  return buildInvitationPreview(db, deps, row, viewerAccountId, viewerProfile, now);
}

/**
 * Authenticated invitation preview by ID (used when opening IOSWorkspaceJoin from Inbox or push notification).
 * Succeeds only when the caller's verified email matches the invited address; returns undefined otherwise.
 */
export async function previewInvitationById(
  db: WorkspacesDatabase,
  deps: Pick<InvitationStoreDeps, "memberProfiles" | "entitlement">,
  invitationId: string,
  viewerAccountId: string,
  now: number,
): Promise<PreviewInvitationOutput | undefined> {
  const [viewerProfile] = await deps.memberProfiles([viewerAccountId]);
  if (!viewerProfile || !viewerProfile.emailVerified) return undefined;

  const [row] = await db
    .select({
      id: workspaceInvitations.id,
      workspaceId: workspaceInvitations.workspaceId,
      email: workspaceInvitations.email,
      role: workspaceInvitations.role,
      invitedBy: workspaceInvitations.invitedBy,
      status: workspaceInvitations.status,
      expiresAt: workspaceInvitations.expiresAt,
    })
    .from(workspaceInvitations)
    .where(eq(workspaceInvitations.id, invitationId));

  if (!row || normalizeInvitationEmail(viewerProfile.email) !== row.email) return undefined;
  return buildInvitationPreview(db, deps, row, viewerAccountId, viewerProfile, now);
}
