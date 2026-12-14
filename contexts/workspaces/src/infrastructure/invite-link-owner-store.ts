import { and, eq, sql } from "drizzle-orm";

import {
  inviteLinkExpiresAt,
  inviteLinkExpirySchema,
  workspaceInviteRoleSchema,
  type SetWorkspaceInviteLinkInput,
  type WorkspaceInviteLink,
} from "../contract.ts";
import { generateInviteLinkToken, hashInvitationToken } from "../domain/invitation-token.ts";
import { roleRefusal } from "../domain/workspace-roles.ts";
import {
  diagnoseOwnerWriteRefusal,
  isAccountEligible,
  isExpired,
  liveOwnedWorkspaceExists,
  type BuildWorkspaceJoinUrl,
  type InviteLinkStoreRefusal,
} from "./invite-link-shared.ts";
import { viewerRole } from "./member-store.ts";
import { workspaceInviteLinks } from "./schema.ts";
import type { WorkspacesDatabase, WriteContext } from "./workspace-queries.ts";

// Owner controls for a Workspace's reusable Invite link: reading its settings, turning it on or off,
// and rotating the token.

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
