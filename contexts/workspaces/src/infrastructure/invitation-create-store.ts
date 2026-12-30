import { and, eq, lte, sql } from "drizzle-orm";

import {
  INVITATION_TTL_MS,
  MAX_INVITATIONS_PER_ACCOUNT_PER_DAY,
  MAX_MEMBERS_PER_WORKSPACE,
  type CreateInvitationsInput,
  type CreateInvitationsOutput,
  type InvitationCreateItem,
  type WorkspaceInvitation,
} from "../contract.ts";
import {
  generateInvitationToken,
  hashInvitationToken,
  normalizeInvitationEmail,
} from "../domain/invitation-token.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import { checkInviteAccess, countDailyInvitations, emailSchema } from "./invitation-access.ts";
import { findNeedsUpgradeEmails } from "./invitation-check.ts";
import type { InvitationStoreDeps, InvitationStoreRefusal } from "./invitation-store-types.ts";
import { enqueueMembershipAlert } from "./membership-alerts.ts";
import { workspaceInvitations, workspaceMemberEvents, workspaceMemberships } from "./schema.ts";
import type { WorkspacesDatabase, WriteContext } from "./workspace-queries.ts";

// Sending one or more email invitations, including re-invite rotation and rollback when delivery fails.

interface InvitationSnapshot {
  readonly role: string;
  readonly invitedBy: string;
  readonly tokenHash: string;
  readonly expiresAt: number;
  readonly createdAt: number;
}

/**
 * Undo a just-written invitation after delivery failed: restore the previous token when re-inviting, or delete the new
 * row, and drop its `invited` event in the same batch.
 */
async function rollbackInvitation(
  db: WorkspacesDatabase,
  invitationId: string,
  eventId: string,
  tokenHash: string,
  previousSnapshot: InvitationSnapshot | undefined,
): Promise<void> {
  if (previousSnapshot) {
    await db.batch([
      db
        .update(workspaceInvitations)
        .set({
          role: previousSnapshot.role,
          invitedBy: previousSnapshot.invitedBy,
          tokenHash: previousSnapshot.tokenHash,
          expiresAt: previousSnapshot.expiresAt,
          createdAt: previousSnapshot.createdAt,
        })
        .where(
          and(
            eq(workspaceInvitations.id, invitationId),
            eq(workspaceInvitations.status, "pending"),
            eq(workspaceInvitations.tokenHash, tokenHash),
          ),
        ),
      db.delete(workspaceMemberEvents).where(eq(workspaceMemberEvents.id, eventId)),
    ]);
    return;
  }
  await db.batch([
    db
      .delete(workspaceInvitations)
      .where(
        and(
          eq(workspaceInvitations.id, invitationId),
          eq(workspaceInvitations.status, "pending"),
          eq(workspaceInvitations.tokenHash, tokenHash),
        ),
      ),
    db.delete(workspaceMemberEvents).where(eq(workspaceMemberEvents.id, eventId)),
  ]);
}

/**
 * Invites one or more email addresses into a Workspace with `role`, returning one status per unique email.
 * At most one pending invitation exists per `(workspace_id, email)`; re-inviting rotates the token and extends expiry.
 */
export async function createInvitations(
  db: WorkspacesDatabase,
  deps: InvitationStoreDeps,
  write: WriteContext,
  input: CreateInvitationsInput,
): Promise<
  { readonly ok: true; readonly output: CreateInvitationsOutput } | InvitationStoreRefusal
> {
  const checked = await checkInviteAccess(db, write.accountId, input.id);
  if (!checked.ok) return checked;
  if (checked.access.memberCount >= MAX_MEMBERS_PER_WORKSPACE) {
    return { ok: false, reason: "member_limit_reached" };
  }

  const [eligibility] = await db
    .select({ allowed: sql<number>`${write.accountNotDeleting}` })
    .from(sql`(select 1)`);
  if (!eligibility?.allowed) return { ok: false, reason: "account_deleting" };

  const memberRows = await db
    .select({ accountId: workspaceMemberships.accountId })
    .from(workspaceMemberships)
    .where(eq(workspaceMemberships.workspaceId, input.id));
  const profileRows = await deps.memberProfiles([
    write.accountId,
    ...memberRows.map((row) => row.accountId),
  ]);
  const memberEmails = new Set<string>();
  let inviterName = "Someone";
  for (const profile of profileRows) {
    if (profile.id === write.accountId) inviterName = profile.name;
    if (memberRows.some((row) => row.accountId === profile.id)) {
      memberEmails.add(normalizeInvitationEmail(profile.email));
    }
  }

  const candidateEmails = [
    ...new Set(
      input.emails
        .map((raw) => normalizeInvitationEmail(raw.trim()))
        .filter((email) => emailSchema.safeParse(email).success && !memberEmails.has(email)),
    ),
  ];
  const [upgradeEmails, recipientProfiles] = await Promise.all([
    findNeedsUpgradeEmails(db, deps, candidateEmails, input.role),
    deps.memberProfilesByEmails && candidateEmails.length > 0
      ? deps.memberProfilesByEmails(candidateEmails)
      : Promise.resolve([]),
  ]);
  const verifiedRecipientByEmail = new Map<string, string>();
  for (const profile of recipientProfiles) {
    if (profile.emailVerified) {
      verifiedRecipientByEmail.set(normalizeInvitationEmail(profile.email), profile.id);
    }
  }

  let sentToday = await countDailyInvitations(db, write.accountId, write.now);
  const seen = new Set<string>();
  const results: InvitationCreateItem[] = [];

  for (const raw of input.emails) {
    const trimmed = raw.trim();
    const normalized = normalizeInvitationEmail(trimmed);
    if (seen.has(normalized)) continue;
    seen.add(normalized);

    if (!emailSchema.safeParse(normalized).success) {
      results.push({ email: trimmed, status: "invalidEmail" });
      continue;
    }
    if (memberEmails.has(normalized)) {
      results.push({ email: normalized, status: "alreadyMember" });
      continue;
    }
    if (sentToday >= MAX_INVITATIONS_PER_ACCOUNT_PER_DAY) {
      results.push({ email: normalized, status: "rateLimited" });
      continue;
    }

    const token = generateInvitationToken();
    const tokenHash = await hashInvitationToken(token);
    const expiresAt = write.now + INVITATION_TTL_MS;
    const eventId = uuidv7(write.now);

    const [existingPending] = await db
      .select({
        id: workspaceInvitations.id,
        role: workspaceInvitations.role,
        invitedBy: workspaceInvitations.invitedBy,
        tokenHash: workspaceInvitations.tokenHash,
        expiresAt: workspaceInvitations.expiresAt,
        createdAt: workspaceInvitations.createdAt,
      })
      .from(workspaceInvitations)
      .where(
        and(
          eq(workspaceInvitations.workspaceId, input.id),
          eq(workspaceInvitations.email, normalized),
          eq(workspaceInvitations.status, "pending"),
        ),
      );

    const needsUpgrade = upgradeEmails.has(normalized);
    const ownedByOther =
      existingPending !== undefined &&
      checked.access.role !== "owner" &&
      existingPending.invitedBy !== write.accountId;

    // A Member cannot hijack, overwrite, or learn about an active pending invitation issued by someone else.
    if (ownedByOther && existingPending.expiresAt > write.now) {
      results.push({ email: normalized, status: "sent", needsUpgrade });
      continue;
    }

    let invitationId: string;
    const accountId = verifiedRecipientByEmail.get(normalized);
    let resent = false;
    let previousSnapshot: InvitationSnapshot | undefined;

    if (existingPending && !ownedByOther) {
      resent = true;
      invitationId = existingPending.id;
      previousSnapshot = {
        role: existingPending.role,
        invitedBy: existingPending.invitedBy,
        tokenHash: existingPending.tokenHash,
        expiresAt: existingPending.expiresAt,
        createdAt: existingPending.createdAt,
      };
      const [updated] = await db.batch([
        db
          .update(workspaceInvitations)
          .set({
            role: input.role,
            invitedBy: write.accountId,
            tokenHash,
            expiresAt,
            createdAt: write.now,
          })
          .where(
            and(
              eq(workspaceInvitations.id, existingPending.id),
              eq(workspaceInvitations.status, "pending"),
              eq(workspaceInvitations.tokenHash, existingPending.tokenHash),
              checked.access.role === "owner"
                ? undefined
                : eq(workspaceInvitations.invitedBy, write.accountId),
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
              subjectEmail: sql`${normalized}`.as("subject_email"),
              role: sql`${input.role}`.as("role"),
              via: sql`'invitation'`.as("via"),
              createdAt: sql`${write.now}`.as("created_at"),
            })
            .from(sql`(select 1)`)
            .where(
              and(
                sql`exists (select 1 from ${workspaceInvitations} where ${workspaceInvitations.id} = ${existingPending.id} and ${workspaceInvitations.tokenHash} = ${tokenHash})`,
                write.accountNotDeleting,
              ),
            ),
        ),
        enqueueMembershipAlert(db, write, input.id, accountId, {
          id: invitationId,
          tokenHash,
          revision: eventId,
        }),
      ]);
      if (updated.length === 0) {
        const [stillAllowed] = await db
          .select({ allowed: sql<number>`${write.accountNotDeleting}` })
          .from(sql`(select 1)`);
        if (!stillAllowed?.allowed) return { ok: false, reason: "account_deleting" };
        results.push({ email: normalized, status: "sent", needsUpgrade });
        continue;
      }
    } else {
      invitationId = uuidv7(write.now);
      const retireExpired =
        ownedByOther && existingPending
          ? db
              .update(workspaceInvitations)
              .set({ status: "revoked", respondedAt: write.now })
              .where(
                and(
                  eq(workspaceInvitations.id, existingPending.id),
                  eq(workspaceInvitations.status, "pending"),
                  lte(workspaceInvitations.expiresAt, write.now),
                  write.accountNotDeleting,
                ),
              )
          : undefined;
      const noOtherPending = sql<boolean>`not exists (select 1 from ${workspaceInvitations} where ${workspaceInvitations.workspaceId} = ${input.id} and ${workspaceInvitations.email} = ${normalized} and ${workspaceInvitations.status} = 'pending')`;
      const insertInvitation = db
        .insert(workspaceInvitations)
        .select(
          db
            .select({
              id: sql`${invitationId}`.as("id"),
              workspaceId: sql`${input.id}`.as("workspace_id"),
              email: sql`${normalized}`.as("email"),
              role: sql`${input.role}`.as("role"),
              invitedBy: sql`${write.accountId}`.as("invited_by"),
              tokenHash: sql`${tokenHash}`.as("token_hash"),
              status: sql`'pending'`.as("status"),
              expiresAt: sql`${expiresAt}`.as("expires_at"),
              createdAt: sql`${write.now}`.as("created_at"),
              respondedAt: sql`null`.as("responded_at"),
              acceptedBy: sql`null`.as("accepted_by"),
            })
            .from(sql`(select 1)`)
            .where(and(noOtherPending, write.accountNotDeleting)),
        )
        .returning({ id: workspaceInvitations.id });
      const insertEvent = db.insert(workspaceMemberEvents).select(
        db
          .select({
            id: sql`${eventId}`.as("id"),
            workspaceId: sql`${input.id}`.as("workspace_id"),
            kind: sql`'invited'`.as("kind"),
            actorAccountId: sql`${write.accountId}`.as("actor_account_id"),
            subjectAccountId: sql`null`.as("subject_account_id"),
            subjectEmail: sql`${normalized}`.as("subject_email"),
            role: sql`${input.role}`.as("role"),
            via: sql`'invitation'`.as("via"),
            createdAt: sql`${write.now}`.as("created_at"),
          })
          .from(sql`(select 1)`)
          .where(
            and(
              sql`exists (select 1 from ${workspaceInvitations} where ${workspaceInvitations.id} = ${invitationId} and ${workspaceInvitations.tokenHash} = ${tokenHash})`,
              write.accountNotDeleting,
            ),
          ),
      );
      const alert = enqueueMembershipAlert(db, write, input.id, accountId, {
        id: invitationId,
        tokenHash,
        revision: eventId,
      });
      const inserted = retireExpired
        ? (await db.batch([retireExpired, insertInvitation, insertEvent, alert]))[1]
        : (await db.batch([insertInvitation, insertEvent, alert]))[0];
      if (inserted.length === 0) {
        const [stillAllowed] = await db
          .select({ allowed: sql<number>`${write.accountNotDeleting}` })
          .from(sql`(select 1)`);
        if (!stillAllowed?.allowed) return { ok: false, reason: "account_deleting" };
        results.push({ email: normalized, status: "sent", needsUpgrade });
        continue;
      }
    }

    sentToday += 1;

    const delivery = await deps.sendInvitationEmail({
      to: normalized,
      workspaceName: checked.access.workspaceName,
      inviterName,
      role: input.role,
      token,
      initiatorAccountId: write.accountId,
    });

    if (delivery === "rate_limited") {
      await rollbackInvitation(db, invitationId, eventId, tokenHash, previousSnapshot);
      sentToday -= 1;
      results.push({ email: normalized, status: "rateLimited" });
      continue;
    }

    const invitation: WorkspaceInvitation = {
      id: invitationId,
      workspaceId: input.id,
      email: normalized,
      role: input.role,
      invitedBy: { accountId: write.accountId, name: inviterName },
      createdAt: write.now,
      expiresAt,
      canRevoke: true,
      ...(needsUpgrade && { needsUpgrade: true }),
    };

    if (delivery === "failed") {
      if (previousSnapshot) {
        await rollbackInvitation(db, invitationId, eventId, tokenHash, previousSnapshot);
        sentToday -= 1;
        results.push({ email: normalized, status: "failed", needsUpgrade });
        continue;
      }
      results.push({ email: normalized, status: "failed", invitation, needsUpgrade });
      continue;
    }

    results.push({
      email: normalized,
      status: "sent",
      invitation,
      needsUpgrade,
      ...(resent && { resent: true }),
    });
  }

  return { ok: true, output: { results } };
}
