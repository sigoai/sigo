import { and, count, eq, gt, isNull, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { z } from "zod";

import {
  ZERO_MEMBER_IMPACT,
  type WorkspaceMembershipEffects,
} from "../application/workspace-membership-effects.ts";
import { INVITATION_DAY_WINDOW_MS, workspaceRoleSchema, type WorkspaceRole } from "../contract.ts";
import { roleCanInvite } from "../domain/workspace-roles.ts";
import type { InvitationStoreRefusal } from "./invitation-store-types.ts";
import {
  workspaceInvitations,
  workspaceMemberEvents,
  workspaceMemberships,
  workspaces,
} from "./schema.ts";
import { memberCount, type WorkspacesDatabase } from "./workspace-queries.ts";

// Inviter permission checks, invitation rate counts, and the membership effects that revoke a
// departing member's pending invitations.

export const emailSchema: z.ZodEmail = z
  .email()
  .refine((email) => !email.toLowerCase().endsWith("@lark-sub.invalid"));

export interface InviterWorkspaceAccess {
  readonly role: WorkspaceRole;
  readonly workspaceName: string;
  readonly memberCount: number;
}

/** Verifies the Account belongs to a live Workspace and has permission to invite (Owner, or Member while enabled). */
export async function checkInviteAccess(
  db: WorkspacesDatabase,
  accountId: string,
  workspaceId: string,
): Promise<
  { readonly ok: true; readonly access: InviterWorkspaceAccess } | InvitationStoreRefusal
> {
  const [row] = await db
    .select({
      role: workspaceMemberships.role,
      membersCanInvite: workspaces.membersCanInvite,
      workspaceName: workspaces.name,
      memberCount,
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
    access: { role, workspaceName: row.workspaceName, memberCount: row.memberCount },
  };
}

/** Counts invitation sends by `accountId` within the rolling 24-hour abuse window. */
export async function countDailyInvitations(
  db: WorkspacesDatabase,
  accountId: string,
  now: number,
): Promise<number> {
  const since = now - INVITATION_DAY_WINDOW_MS;
  const [row] = await db
    .select({ value: count() })
    .from(workspaceMemberEvents)
    .where(
      and(
        eq(workspaceMemberEvents.kind, "invited"),
        eq(workspaceMemberEvents.actorAccountId, accountId),
        gt(workspaceMemberEvents.createdAt, since),
      ),
    );
  return row?.value ?? 0;
}

/** Counts pending (non-expired) invitations issued by `accountId` in `workspaceId`. */
export async function countPendingInvitationsByInviter(
  db: WorkspacesDatabase,
  workspaceId: string,
  accountId: string,
  now: number,
): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(workspaceInvitations)
    .where(
      and(
        eq(workspaceInvitations.workspaceId, workspaceId),
        eq(workspaceInvitations.invitedBy, accountId),
        eq(workspaceInvitations.status, "pending"),
        gt(workspaceInvitations.expiresAt, now),
      ),
    );
  return row?.value ?? 0;
}

/**
 * Statement that revokes all pending invitations issued by `accountId` in `workspaceId`, meant to run inside
 * the member removal / leave D1 batch (ADR-0052). When `guard` is provided, revocations apply only if the
 * membership departure itself succeeds.
 */
export function revokePendingInvitationsByInviter(
  db: WorkspacesDatabase,
  workspaceId: string,
  accountId: string,
  now: number,
  guard?: SQL<boolean>,
): BatchItem<"sqlite"> {
  return db
    .update(workspaceInvitations)
    .set({ status: "revoked", respondedAt: now })
    .where(
      and(
        eq(workspaceInvitations.workspaceId, workspaceId),
        eq(workspaceInvitations.invitedBy, accountId),
        eq(workspaceInvitations.status, "pending"),
        guard,
      ),
    );
}

/**
 * Default `WorkspaceMembershipEffects` implementation wired with `workspace_invitations`: reports pending invitations issued
 * by a departing member in `impact` and atomically revokes them inside the removal/leave D1 batch (ADR-0052).
 */
export function createInvitationMembershipEffects(
  now: () => number = () => Date.now(),
): WorkspaceMembershipEffects {
  return {
    impact: async (db, workspaceId, accountId) => ({
      ...ZERO_MEMBER_IMPACT,
      pendingInvitations: await countPendingInvitationsByInviter(db, workspaceId, accountId, now()),
    }),
    onMemberDeparting: (db, { workspaceId, accountId, now: at, guard }) => [
      revokePendingInvitationsByInviter(db, workspaceId, accountId, at, guard),
    ],
    onMemberDemotedToGuest: () => [],
  };
}
