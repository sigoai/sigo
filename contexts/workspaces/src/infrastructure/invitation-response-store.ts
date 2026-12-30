import { and, eq, gt, isNull } from "drizzle-orm";

import {
  workspaceInviteRoleSchema,
  type AcceptInvitationOutput,
  type RespondInvitationInput,
} from "../contract.ts";
import { hashInvitationToken, normalizeInvitationEmail } from "../domain/invitation-token.ts";
import type { InvitationStoreDeps, InvitationStoreRefusal } from "./invitation-store-types.ts";
import { admitMember } from "./member-admission.ts";
import type { MemberProfiles } from "./member-store.ts";
import { workspaceInvitations, workspaces } from "./schema.ts";
import { findWorkspace, type WorkspacesDatabase, type WriteContext } from "./workspace-queries.ts";

// Accepting and declining an invitation, under ADR-0052's two proof rules (secret token or verified
// email match by invitation id).

interface InvitationRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly email: string;
  readonly role: string;
  readonly invitedBy: string;
  readonly status: string;
  readonly expiresAt: number;
  readonly acceptedBy: string | null;
}

/**
 * Resolves an invitation for `accept` or `decline` under ADR-0052's two proof rules:
 * - holding the secret email `token` allows any signed-in Account to respond;
 * - without a token, `invitationId` succeeds only when the Account's verified email matches the invited address.
 */
async function resolveAuthorizedInvitation(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  accountId: string,
  input: RespondInvitationInput,
): Promise<InvitationRecord | undefined> {
  if (input.token !== undefined) {
    const tokenHash = await hashInvitationToken(input.token);
    const [row] = await db
      .select({
        id: workspaceInvitations.id,
        workspaceId: workspaceInvitations.workspaceId,
        email: workspaceInvitations.email,
        role: workspaceInvitations.role,
        invitedBy: workspaceInvitations.invitedBy,
        status: workspaceInvitations.status,
        expiresAt: workspaceInvitations.expiresAt,
        acceptedBy: workspaceInvitations.acceptedBy,
      })
      .from(workspaceInvitations)
      .where(eq(workspaceInvitations.tokenHash, tokenHash));
    return row;
  }

  if (input.invitationId === undefined) return undefined;
  const [row] = await db
    .select({
      id: workspaceInvitations.id,
      workspaceId: workspaceInvitations.workspaceId,
      email: workspaceInvitations.email,
      role: workspaceInvitations.role,
      invitedBy: workspaceInvitations.invitedBy,
      status: workspaceInvitations.status,
      expiresAt: workspaceInvitations.expiresAt,
      acceptedBy: workspaceInvitations.acceptedBy,
    })
    .from(workspaceInvitations)
    .where(eq(workspaceInvitations.id, input.invitationId));
  if (!row) return undefined;

  const [caller] = await profiles([accountId]);
  if (!caller || !caller.emailVerified || normalizeInvitationEmail(caller.email) !== row.email) {
    return undefined;
  }
  return row;
}

/**
 * Accepts an invitation through `admitMember` (`via = 'invitation'`).
 * Expired, revoked, declined, and invitations accepted by another Account are refused; repeating `accept` by the
 * Account that already accepted it (and is still a member) is idempotent.
 */
export async function acceptInvitation(
  db: WorkspacesDatabase,
  deps: Pick<InvitationStoreDeps, "memberProfiles" | "entitlement">,
  write: WriteContext,
  input: RespondInvitationInput,
): Promise<
  { readonly ok: true; readonly output: AcceptInvitationOutput } | InvitationStoreRefusal
> {
  const row = await resolveAuthorizedInvitation(db, deps.memberProfiles, write.accountId, input);
  if (!row) return { ok: false, reason: "not_found" };

  const [liveWorkspace] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.id, row.workspaceId), isNull(workspaces.deletedAt)));
  if (!liveWorkspace) return { ok: false, reason: "not_found" };

  const settled = await classifyInvitationState(db, row, write.accountId, write.now);
  if (settled) return settled;

  const role = workspaceInviteRoleSchema.parse(row.role);
  const [callerProfile] = await deps.memberProfiles([write.accountId]);
  const admitted = await admitMember(db, {
    workspaceId: row.workspaceId,
    accountId: write.accountId,
    role,
    via: "invitation",
    invitedBy: row.invitedBy,
    now: write.now,
    accountNotDeleting: write.accountNotDeleting,
    entitlement: deps.entitlement,
    claimInvitationId: row.id,
    memberName: callerProfile?.name,
  });

  if (admitted.ok) {
    return {
      ok: true,
      output: { workspace: admitted.workspace, alreadyMember: admitted.alreadyMember },
    };
  }
  if (admitted.reason !== "invitation_race" && admitted.reason !== "access_request_race") {
    return { ok: false, reason: admitted.reason };
  }

  const [raced] = await db
    .select({
      id: workspaceInvitations.id,
      workspaceId: workspaceInvitations.workspaceId,
      email: workspaceInvitations.email,
      role: workspaceInvitations.role,
      invitedBy: workspaceInvitations.invitedBy,
      status: workspaceInvitations.status,
      expiresAt: workspaceInvitations.expiresAt,
      acceptedBy: workspaceInvitations.acceptedBy,
    })
    .from(workspaceInvitations)
    .where(eq(workspaceInvitations.id, row.id));
  if (!raced) return { ok: false, reason: "not_found" };
  return (
    (await classifyInvitationState(db, raced, write.accountId, write.now)) ?? {
      ok: false,
      reason: "invitation_revoked",
    }
  );
}

async function classifyInvitationState(
  db: WorkspacesDatabase,
  row: InvitationRecord,
  accountId: string,
  now: number,
): Promise<
  | { readonly ok: true; readonly output: AcceptInvitationOutput }
  | InvitationStoreRefusal
  | undefined
> {
  if (row.status === "revoked" || row.status === "declined") {
    return { ok: false, reason: "invitation_revoked" };
  }
  if (row.status === "accepted") {
    if (row.acceptedBy === accountId) {
      const existing = await findWorkspace(db, accountId, row.workspaceId);
      if (existing) return { ok: true, output: { workspace: existing, alreadyMember: true } };
    }
    return { ok: false, reason: "invitation_already_accepted" };
  }
  if (row.expiresAt <= now) {
    return { ok: false, reason: "invitation_expired" };
  }
  return undefined;
}

/**
 * Declines a pending invitation silently (no email, notification, or membership event is sent to the inviter).
 * Idempotent when already declined.
 */
export async function declineInvitation(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  write: WriteContext,
  input: RespondInvitationInput,
): Promise<
  | { readonly ok: true; readonly declined: true; readonly workspaceId: string }
  | InvitationStoreRefusal
> {
  const row = await resolveAuthorizedInvitation(db, profiles, write.accountId, input);
  if (!row) return { ok: false, reason: "not_found" };

  const [liveWorkspace] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.id, row.workspaceId), isNull(workspaces.deletedAt)));
  if (!liveWorkspace) return { ok: false, reason: "not_found" };

  if (row.status === "declined") return { ok: true, declined: true, workspaceId: row.workspaceId };
  if (row.status === "revoked") return { ok: false, reason: "invitation_revoked" };
  if (row.status === "accepted") return { ok: false, reason: "invitation_already_accepted" };
  if (row.expiresAt <= write.now) return { ok: false, reason: "invitation_expired" };

  const [updated] = await db
    .update(workspaceInvitations)
    .set({ status: "declined", respondedAt: write.now })
    .where(
      and(
        eq(workspaceInvitations.id, row.id),
        eq(workspaceInvitations.status, "pending"),
        gt(workspaceInvitations.expiresAt, write.now),
        write.accountNotDeleting,
      ),
    )
    .returning({ id: workspaceInvitations.id });

  if (updated) return { ok: true, declined: true, workspaceId: row.workspaceId };

  const [raced] = await db
    .select({ status: workspaceInvitations.status, expiresAt: workspaceInvitations.expiresAt })
    .from(workspaceInvitations)
    .where(eq(workspaceInvitations.id, row.id));
  if (!raced) return { ok: false, reason: "not_found" };
  if (raced.status === "declined")
    return { ok: true, declined: true, workspaceId: row.workspaceId };
  if (raced.status === "revoked") return { ok: false, reason: "invitation_revoked" };
  if (raced.status === "accepted") return { ok: false, reason: "invitation_already_accepted" };
  if (raced.expiresAt <= write.now) return { ok: false, reason: "invitation_expired" };
  return { ok: false, reason: "account_deleting" };
}
