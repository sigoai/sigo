import { and, desc, eq, gt, sql } from "drizzle-orm";

import {
  INVITATION_TTL_MS,
  MAX_INVITATIONS_PER_ACCOUNT_PER_DAY,
  workspaceInviteRoleSchema,
  type InvitationActionInput,
  type RevokeInvitationOutput,
  type WorkspaceInvitation,
} from "../contract.ts";
import {
  generateInvitationToken,
  hashInvitationToken,
  normalizeInvitationEmail,
} from "../domain/invitation-token.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import { checkInviteAccess, countDailyInvitations } from "./invitation-access.ts";
import { findNeedsUpgradeEmails } from "./invitation-check.ts";
import type { InvitationStoreDeps, InvitationStoreRefusal } from "./invitation-store-types.ts";
import { workspaceInvitations, workspaceMemberEvents } from "./schema.ts";
import type { WorkspacesDatabase, WriteContext } from "./workspace-queries.ts";

// Listing, revoking, and resending pending invitations.

/**
 * Lists non-expired pending invitations for a Workspace. The Owner sees all pending invitations; a Member (when
 * `Members can invite` is on) sees only invitations they sent so other invitees' emails stay private.
 */
export async function listPendingInvitations(
  db: WorkspacesDatabase,
  deps: Pick<InvitationStoreDeps, "memberProfiles" | "memberProfilesByEmails" | "entitlement">,
  accountId: string,
  workspaceId: string,
  now: number,
): Promise<
  { readonly ok: true; readonly invitations: WorkspaceInvitation[] } | InvitationStoreRefusal
> {
  const checked = await checkInviteAccess(db, accountId, workspaceId);
  if (!checked.ok) return checked;

  const isOwner = checked.access.role === "owner";
  const rows = await db
    .select({
      id: workspaceInvitations.id,
      workspaceId: workspaceInvitations.workspaceId,
      email: workspaceInvitations.email,
      role: workspaceInvitations.role,
      invitedBy: workspaceInvitations.invitedBy,
      createdAt: workspaceInvitations.createdAt,
      expiresAt: workspaceInvitations.expiresAt,
    })
    .from(workspaceInvitations)
    .where(
      and(
        eq(workspaceInvitations.workspaceId, workspaceId),
        eq(workspaceInvitations.status, "pending"),
        gt(workspaceInvitations.expiresAt, now),
        isOwner ? undefined : eq(workspaceInvitations.invitedBy, accountId),
      ),
    )
    .orderBy(desc(workspaceInvitations.createdAt), desc(workspaceInvitations.id));

  const memberInviteEmails = rows
    .filter((row) => row.role === "member")
    .map((row) => normalizeInvitationEmail(row.email));
  const [inviterProfiles, upgradeEmails] = await Promise.all([
    deps.memberProfiles(rows.map((row) => row.invitedBy)),
    findNeedsUpgradeEmails(db, deps, memberInviteEmails, "member"),
  ]);
  const namesById = new Map(inviterProfiles.map((profile) => [profile.id, profile.name]));

  const invitations: WorkspaceInvitation[] = [];
  for (const row of rows) {
    const role = workspaceInviteRoleSchema.parse(row.role);
    const needsUpgrade =
      role === "member" && upgradeEmails.has(normalizeInvitationEmail(row.email));
    invitations.push({
      id: row.id,
      workspaceId: row.workspaceId,
      email: row.email,
      role,
      invitedBy: {
        accountId: row.invitedBy,
        name: namesById.get(row.invitedBy) ?? "Former member",
      },
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      canRevoke: isOwner || row.invitedBy === accountId,
      ...(needsUpgrade && { needsUpgrade: true }),
    });
  }

  return { ok: true, invitations };
}

/**
 * Revokes a pending invitation. The Owner can revoke any invitation in the Workspace; a Member (while `Members can invite`
 * is on) can revoke only invitations they sent.
 */
export async function revokeInvitation(
  db: WorkspacesDatabase,
  write: WriteContext,
  input: InvitationActionInput,
): Promise<
  { readonly ok: true; readonly revoked: RevokeInvitationOutput } | InvitationStoreRefusal
> {
  const checked = await checkInviteAccess(db, write.accountId, input.id);
  if (!checked.ok) return checked;

  const [row] = await db
    .select({
      id: workspaceInvitations.id,
      email: workspaceInvitations.email,
      role: workspaceInvitations.role,
      invitedBy: workspaceInvitations.invitedBy,
      status: workspaceInvitations.status,
    })
    .from(workspaceInvitations)
    .where(
      and(
        eq(workspaceInvitations.id, input.invitationId),
        eq(workspaceInvitations.workspaceId, input.id),
      ),
    );

  if (!row || row.status !== "pending") return { ok: false, reason: "not_found" };
  if (checked.access.role !== "owner" && row.invitedBy !== write.accountId) {
    return { ok: false, reason: "owner_only" };
  }

  const [updated] = await db
    .update(workspaceInvitations)
    .set({ status: "revoked", respondedAt: write.now })
    .where(
      and(
        eq(workspaceInvitations.id, input.invitationId),
        eq(workspaceInvitations.workspaceId, input.id),
        eq(workspaceInvitations.status, "pending"),
        write.accountNotDeleting,
      ),
    )
    .returning({ id: workspaceInvitations.id });

  if (!updated) {
    const [eligibility] = await db
      .select({ allowed: sql<number>`${write.accountNotDeleting}` })
      .from(sql`(select 1)`);
    return eligibility?.allowed
      ? { ok: false, reason: "not_found" }
      : { ok: false, reason: "account_deleting" };
  }

  return {
    ok: true,
    revoked: {
      id: row.id,
      email: row.email,
      role: workspaceInviteRoleSchema.parse(row.role),
    },
  };
}

/**
 * Resends a pending invitation: rotates the secret token, extends `expires_at` by 7 days, and emails the invitee.
 */
export async function resendInvitation(
  db: WorkspacesDatabase,
  deps: InvitationStoreDeps,
  write: WriteContext,
  input: InvitationActionInput,
): Promise<
  { readonly ok: true; readonly invitation: WorkspaceInvitation } | InvitationStoreRefusal
> {
  const checked = await checkInviteAccess(db, write.accountId, input.id);
  if (!checked.ok) return checked;

  const [row] = await db
    .select({
      id: workspaceInvitations.id,
      workspaceId: workspaceInvitations.workspaceId,
      email: workspaceInvitations.email,
      role: workspaceInvitations.role,
      invitedBy: workspaceInvitations.invitedBy,
      status: workspaceInvitations.status,
      tokenHash: workspaceInvitations.tokenHash,
      expiresAt: workspaceInvitations.expiresAt,
      createdAt: workspaceInvitations.createdAt,
    })
    .from(workspaceInvitations)
    .where(
      and(
        eq(workspaceInvitations.id, input.invitationId),
        eq(workspaceInvitations.workspaceId, input.id),
      ),
    );

  if (!row || row.status !== "pending") return { ok: false, reason: "not_found" };
  if (checked.access.role !== "owner" && row.invitedBy !== write.accountId) {
    return { ok: false, reason: "owner_only" };
  }

  if (
    (await countDailyInvitations(db, write.accountId, write.now)) >=
    MAX_INVITATIONS_PER_ACCOUNT_PER_DAY
  ) {
    return { ok: false, reason: "invitation_rate_limited" };
  }

  const role = workspaceInviteRoleSchema.parse(row.role);
  const token = generateInvitationToken();
  const tokenHash = await hashInvitationToken(token);
  const expiresAt = write.now + INVITATION_TTL_MS;
  const eventId = uuidv7(write.now);

  const [updated] = await db.batch([
    db
      .update(workspaceInvitations)
      .set({
        tokenHash,
        expiresAt,
        createdAt: write.now,
      })
      .where(
        and(
          eq(workspaceInvitations.id, row.id),
          eq(workspaceInvitations.workspaceId, input.id),
          eq(workspaceInvitations.status, "pending"),
          eq(workspaceInvitations.tokenHash, row.tokenHash),
          write.accountNotDeleting,
        ),
      )
      .returning({ id: workspaceInvitations.id }),
    db.insert(workspaceMemberEvents).select(
      db
        .select({
          id: sql`${eventId}`.as("id"),
          workspaceId: sql`${input.id}`.as("workspace_id"),
          kind: sql`'invited'`.as("kind"),
          actorAccountId: sql`${write.accountId}`.as("actor_account_id"),
          subjectAccountId: sql`null`.as("subject_account_id"),
          subjectEmail: sql`${row.email}`.as("subject_email"),
          role: sql`${role}`.as("role"),
          via: sql`'invitation'`.as("via"),
          createdAt: sql`${write.now}`.as("created_at"),
        })
        .from(sql`(select 1)`)
        .where(
          and(
            sql`exists (select 1 from ${workspaceInvitations} where ${workspaceInvitations.id} = ${row.id} and ${workspaceInvitations.tokenHash} = ${tokenHash})`,
            write.accountNotDeleting,
          ),
        ),
    ),
  ]);

  if (updated.length === 0) {
    const [eligibility] = await db
      .select({ allowed: sql<number>`${write.accountNotDeleting}` })
      .from(sql`(select 1)`);
    return eligibility?.allowed
      ? { ok: false, reason: "not_found" }
      : { ok: false, reason: "account_deleting" };
  }

  const [inviterProfile] = await deps.memberProfiles([row.invitedBy]);
  const [senderProfile] =
    row.invitedBy === write.accountId
      ? [inviterProfile]
      : await deps.memberProfiles([write.accountId]);
  const inviterName = inviterProfile?.name ?? "Former member";
  const senderName = senderProfile?.name ?? inviterName;

  const delivery = await deps.sendInvitationEmail({
    to: row.email,
    workspaceName: checked.access.workspaceName,
    inviterName: senderName,
    role,
    token,
    initiatorAccountId: write.accountId,
  });
  if (delivery === "rate_limited" || delivery === "failed") {
    await db.batch([
      db
        .update(workspaceInvitations)
        .set({
          tokenHash: row.tokenHash,
          expiresAt: row.expiresAt,
          createdAt: row.createdAt,
        })
        .where(
          and(
            eq(workspaceInvitations.id, row.id),
            eq(workspaceInvitations.workspaceId, input.id),
            eq(workspaceInvitations.status, "pending"),
            eq(workspaceInvitations.tokenHash, tokenHash),
          ),
        ),
      db.delete(workspaceMemberEvents).where(eq(workspaceMemberEvents.id, eventId)),
    ]);
    return {
      ok: false,
      reason:
        delivery === "rate_limited" ? "invitation_rate_limited" : "invitation_delivery_failed",
    };
  }

  if (deps.notifyInvitationPush && deps.memberProfilesByEmails) {
    const matched = await deps.memberProfilesByEmails([row.email]);
    const recipient = matched.find(
      (profile) => profile.emailVerified && normalizeInvitationEmail(profile.email) === row.email,
    );
    if (recipient) {
      await deps.notifyInvitationPush({
        recipientAccountId: recipient.id,
        workspaceId: row.workspaceId,
        workspaceName: checked.access.workspaceName,
        inviterName: senderName,
        role,
        invitationId: row.id,
      });
    }
  }

  return {
    ok: true,
    invitation: {
      id: row.id,
      workspaceId: row.workspaceId,
      email: row.email,
      role,
      invitedBy: { accountId: row.invitedBy, name: inviterName },
      createdAt: write.now,
      expiresAt,
      canRevoke: checked.access.role === "owner" || row.invitedBy === write.accountId,
    },
  };
}
