import { and, asc, eq, isNull, sql, type SQL } from "drizzle-orm";

import type { WorkspaceEntitlement } from "../application/workspace-entitlement.ts";
import {
  inviteLinkExpiresAt,
  inviteLinkExpirySchema,
  workspaceColorSchema,
  workspaceInviteRoleSchema,
  type JoinInviteLinkOutput,
  type PreviewInviteLinkOutput,
  type SetWorkspaceInviteLinkInput,
  type WorkspaceInviteLink,
} from "../contract.ts";
import { generateInviteLinkToken, hashInvitationToken } from "../domain/invitation-token.ts";
import { roleRefusal } from "../domain/workspace-roles.ts";
import {
  admitMember,
  checkCanJoinWorkspace,
  findJoinedMemberWorkspaceName,
} from "./member-admission.ts";
import { viewerRole, type MemberProfiles } from "./member-store.ts";
import { workspaceInviteLinks, workspaceMemberships, workspaces } from "./schema.ts";
import { memberCount, type WorkspacesDatabase, type WriteContext } from "./workspace-queries.ts";

// D1 reads and writes for reusable Workspace Invite links (ADR-0052, SIGO-588).
// At most one link exists per Workspace (`workspace_id` PK); only the SHA-256 `token_hash` is persisted in D1.

const PREVIEW_MEMBER_LIMIT = 4;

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
    | "account_deleting";
};

function isExpired(expiresAt: number | null, now: number): boolean {
  return expiresAt !== null && expiresAt <= now;
}

async function isAccountEligible(db: WorkspacesDatabase, write: WriteContext): Promise<boolean> {
  const [row] = await db
    .select({ allowed: sql<number>`${write.accountNotDeleting}` })
    .from(sql`(select 1)`);
  return Boolean(row?.allowed);
}

function liveOwnedWorkspaceExists(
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

async function diagnoseOwnerWriteRefusal(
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

/** Reads the Workspace's Invite link settings (Owner only). An expired row is reported as disabled. */
export async function getWorkspaceInviteLink(
  db: WorkspacesDatabase,
  accountId: string,
  workspaceId: string,
  now: number,
): Promise<{ readonly ok: true; readonly link: WorkspaceInviteLink } | InviteLinkStoreRefusal> {
  const viewer = await viewerRole(db, accountId, workspaceId);
  if (!viewer) return { ok: false, reason: "not_found" };
  if (viewer !== "owner") return { ok: false, reason: "owner_only" };

  const [row] = await db
    .select({
      enabled: workspaceInviteLinks.enabled,
      role: workspaceInviteLinks.role,
      expires: workspaceInviteLinks.expires,
      expiresAt: workspaceInviteLinks.expiresAt,
      createdAt: workspaceInviteLinks.createdAt,
      updatedAt: workspaceInviteLinks.updatedAt,
    })
    .from(workspaceInviteLinks)
    .where(eq(workspaceInviteLinks.workspaceId, workspaceId));

  if (!row || !row.enabled || isExpired(row.expiresAt, now)) {
    return { ok: true, link: { enabled: false } };
  }

  return {
    ok: true,
    link: {
      enabled: true,
      role: workspaceInviteRoleSchema.parse(row.role),
      expires: inviteLinkExpirySchema.parse(row.expires),
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    },
  };
}

/**
 * Turns a Workspace's Invite link on or off, or updates its role and expiry while active (Owner only).
 * Turning off sets `enabled = false` so preview and join stop working immediately while still letting Request access
 * resolve the Workspace. Updating role or expiry while already active keeps the existing `token_hash`; turning on from
 * off/expired mints a fresh 32-byte random token.
 */
export async function setWorkspaceInviteLink(
  db: WorkspacesDatabase,
  write: WriteContext,
  input: SetWorkspaceInviteLinkInput,
  buildJoinUrl?: BuildWorkspaceJoinUrl,
): Promise<{ readonly ok: true; readonly link: WorkspaceInviteLink } | InviteLinkStoreRefusal> {
  const viewer = await viewerRole(db, write.accountId, input.id);
  if (!viewer) return { ok: false, reason: "not_found" };
  const denied = roleRefusal(viewer, "owner");
  if (denied) return { ok: false, reason: denied };
  if (!(await isAccountEligible(db, write))) return { ok: false, reason: "account_deleting" };

  const workspaceLiveOwned = liveOwnedWorkspaceExists(db, input.id, write.accountId);

  if (!input.enabled) {
    const [, diagnosticRows] = await db.batch([
      db
        .update(workspaceInviteLinks)
        .set({ enabled: false, updatedAt: write.now })
        .where(
          and(
            eq(workspaceInviteLinks.workspaceId, input.id),
            workspaceLiveOwned,
            write.accountNotDeleting,
          ),
        ),
      db
        .select({
          liveOwned: sql<number>`${workspaceLiveOwned}`,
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
      enabled: workspaceInviteLinks.enabled,
      role: workspaceInviteLinks.role,
      expires: workspaceInviteLinks.expires,
      expiresAt: workspaceInviteLinks.expiresAt,
      createdAt: workspaceInviteLinks.createdAt,
    })
    .from(workspaceInviteLinks)
    .where(eq(workspaceInviteLinks.workspaceId, input.id));

  if (existing && existing.enabled && !isExpired(existing.expiresAt, write.now)) {
    const nextRole = input.role ?? workspaceInviteRoleSchema.parse(existing.role);
    const nextExpires = input.expires ?? inviteLinkExpirySchema.parse(existing.expires);
    const nextExpiresAt =
      input.expires !== undefined
        ? inviteLinkExpiresAt(nextExpires, write.now)
        : existing.expiresAt;

    const updated = await db
      .update(workspaceInviteLinks)
      .set({
        role: nextRole,
        expires: nextExpires,
        expiresAt: nextExpiresAt,
        updatedAt: write.now,
      })
      .where(
        and(
          eq(workspaceInviteLinks.workspaceId, input.id),
          eq(workspaceInviteLinks.enabled, true),
          workspaceLiveOwned,
          write.accountNotDeleting,
        ),
      )
      .returning({ workspaceId: workspaceInviteLinks.workspaceId });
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
      .update(workspaceInviteLinks)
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
      .where(
        and(
          eq(workspaceInviteLinks.workspaceId, input.id),
          workspaceLiveOwned,
          write.accountNotDeleting,
        ),
      )
      .returning({ workspaceId: workspaceInviteLinks.workspaceId });

  if (existing) {
    const updated = await activateExisting();
    if (updated.length === 0) return diagnoseOwnerWriteRefusal(db, write, input.id);
  } else {
    const inserted = await db
      .insert(workspaceInviteLinks)
      .select(
        db
          .select({
            workspaceId: sql`${input.id}`.as("workspace_id"),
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
          .where(and(workspaceLiveOwned, write.accountNotDeleting)),
      )
      .onConflictDoNothing({ target: workspaceInviteLinks.workspaceId })
      .returning({ workspaceId: workspaceInviteLinks.workspaceId });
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
export async function resetWorkspaceInviteLink(
  db: WorkspacesDatabase,
  write: WriteContext,
  workspaceId: string,
  buildJoinUrl?: BuildWorkspaceJoinUrl,
): Promise<{ readonly ok: true; readonly link: WorkspaceInviteLink } | InviteLinkStoreRefusal> {
  const viewer = await viewerRole(db, write.accountId, workspaceId);
  if (!viewer) return { ok: false, reason: "not_found" };
  const denied = roleRefusal(viewer, "owner");
  if (denied) return { ok: false, reason: denied };
  if (!(await isAccountEligible(db, write))) return { ok: false, reason: "account_deleting" };

  const [existing] = await db
    .select({
      enabled: workspaceInviteLinks.enabled,
      role: workspaceInviteLinks.role,
      expires: workspaceInviteLinks.expires,
      expiresAt: workspaceInviteLinks.expiresAt,
      createdAt: workspaceInviteLinks.createdAt,
    })
    .from(workspaceInviteLinks)
    .where(eq(workspaceInviteLinks.workspaceId, workspaceId));

  if (!existing || !existing.enabled || isExpired(existing.expiresAt, write.now)) {
    return { ok: false, reason: "invite_link_invalid" };
  }

  const role = workspaceInviteRoleSchema.parse(existing.role);
  const expires = inviteLinkExpirySchema.parse(existing.expires);
  const nextExpiresAt = inviteLinkExpiresAt(expires, write.now);
  const token = generateInviteLinkToken();
  const tokenHash = await hashInvitationToken(token);
  const workspaceLiveOwned = liveOwnedWorkspaceExists(db, workspaceId, write.accountId);

  const updated = await db
    .update(workspaceInviteLinks)
    .set({
      tokenHash,
      expiresAt: nextExpiresAt,
      updatedAt: write.now,
    })
    .where(
      and(
        eq(workspaceInviteLinks.workspaceId, workspaceId),
        eq(workspaceInviteLinks.enabled, true),
        workspaceLiveOwned,
        write.accountNotDeleting,
      ),
    )
    .returning({ workspaceId: workspaceInviteLinks.workspaceId });
  if (updated.length === 0) return diagnoseOwnerWriteRefusal(db, write, workspaceId);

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
