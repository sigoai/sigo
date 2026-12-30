import { and, eq, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import {
  alwaysAllowWorkspaceEntitlement,
  type WorkspaceEntitlement,
} from "../application/workspace-entitlement.ts";
import type { WorkspaceMembershipEffects } from "../application/workspace-membership-effects.ts";
import type { AssignableWorkspaceRole } from "../contract.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import { roleRefusal } from "../domain/workspace-roles.ts";
import { admissionProof } from "./lark-admission.ts";
import { checkCanJoinWorkspace } from "./member-admission.ts";
import { findWorkspaceMember, viewerRole, type MemberProfiles } from "./member-store.ts";
import {
  activeNonOwnerExists,
  liveWorkspaceExists,
  memberRole,
  nonEmptyBatch,
} from "./member-write-guards.ts";
import type { SetMemberRoleResult } from "./member-write-types.ts";
import {
  workspaceMemberEvents,
  workspaceMemberships,
  workspaceOwnershipTransfers,
  workspaces,
} from "./schema.ts";
import type { WorkspacesDatabase, WriteContext } from "./workspace-queries.ts";

// Role changes between `member` and `guest`, with demotion side effects applied in the same batch.

/**
 * Toggles a non-Owner member between `member` and `guest` (Owner only, ADR-0052). Demoting `member -> guest` removes
 * their Bots from the Workspace in the same D1 batch. Idempotent when the member already has `role`.
 */
export async function setWorkspaceMemberRole(
  db: WorkspacesDatabase,
  profiles: MemberProfiles,
  effects: WorkspaceMembershipEffects,
  write: WriteContext,
  input: {
    readonly id: string;
    readonly accountId: string;
    readonly role: AssignableWorkspaceRole;
  },
  entitlement: WorkspaceEntitlement = alwaysAllowWorkspaceEntitlement,
): Promise<SetMemberRoleResult> {
  const { accountId: actorAccountId, now, accountNotDeleting } = write;
  const { id: workspaceId, accountId: targetAccountId, role: nextRole } = input;

  const diagnose = async (): Promise<
    { readonly currentRole: AssignableWorkspaceRole } | SetMemberRoleResult
  > => {
    const viewer = await viewerRole(db, actorAccountId, workspaceId);
    if (!viewer) return { ok: false, reason: "not_found" };
    const denied = roleRefusal(viewer, "owner");
    if (denied) return { ok: false, reason: denied };
    const currentRole = await memberRole(db, workspaceId, targetAccountId);
    if (!currentRole) return { ok: false, reason: "not_found" };
    if (currentRole === "owner") return { ok: false, reason: "owner_role_immutable" };
    return { currentRole };
  };

  const before = await diagnose();
  if ("ok" in before) return before;

  if (before.currentRole === nextRole) {
    const existing = await findWorkspaceMember(
      db,
      profiles,
      workspaceId,
      targetAccountId,
      actorAccountId,
      true,
    );
    return existing ? { ok: true, member: existing } : { ok: false, reason: "not_found" };
  }

  const currentRole = before.currentRole;
  if (currentRole === "guest" && nextRole === "member") {
    if (!(await checkCanJoinWorkspace(db, entitlement, targetAccountId, "member"))) {
      return { ok: false, reason: "join_limit_reached" };
    }
  }
  const guard = sql<boolean>`(${liveWorkspaceExists(db, workspaceId, actorAccountId)} and ${accountNotDeleting} and ${activeNonOwnerExists(db, workspaceId, targetAccountId, currentRole)})`;
  const effectStatements: readonly BatchItem<"sqlite">[] =
    currentRole === "member" && nextRole === "guest"
      ? [
          ...effects.onMemberDemotedToGuest(db, {
            workspaceId,
            accountId: targetAccountId,
            now,
            guard,
          }),
          db
            .update(workspaceOwnershipTransfers)
            .set({ status: "canceled", respondedAt: now })
            .where(
              and(
                eq(workspaceOwnershipTransfers.workspaceId, workspaceId),
                eq(workspaceOwnershipTransfers.toAccountId, targetAccountId),
                eq(workspaceOwnershipTransfers.status, "pending"),
                guard,
              ),
            ),
        ]
      : [];

  const insertEvent = db.insert(workspaceMemberEvents).select(
    db
      .select({
        id: sql`${uuidv7(now)}`.as("id"),
        workspaceId: workspaceMemberships.workspaceId,
        kind: sql`'role_changed'`.as("kind"),
        actorAccountId: sql`${actorAccountId}`.as("actor_account_id"),
        subjectAccountId: workspaceMemberships.accountId,
        subjectEmail: sql`null`.as("subject_email"),
        role: sql`${nextRole}`.as("role"),
        via: sql`null`.as("via"),
        createdAt: sql`${now}`.as("created_at"),
      })
      .from(workspaceMemberships)
      .where(
        and(
          eq(workspaceMemberships.workspaceId, workspaceId),
          eq(workspaceMemberships.accountId, targetAccountId),
          eq(workspaceMemberships.role, currentRole),
          guard,
        ),
      ),
  );
  const updateMembership = db
    .update(workspaceMemberships)
    .set({
      role: nextRole,
      paused: 0,
      ...(nextRole === "member"
        ? admissionProof(db, workspaceId, targetAccountId).promotion(write.now)
        : { verifiedAt: null, verificationDeadline: null }),
    })
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, targetAccountId),
        eq(workspaceMemberships.role, currentRole),
        guard,
      ),
    )
    .returning({ accountId: workspaceMemberships.accountId });

  const bumpRosterVersion = db
    .update(workspaces)
    .set({ rosterVersion: sql`${workspaces.rosterVersion} + 1` })
    .where(and(eq(workspaces.id, workspaceId), guard));
  const results = await db.batch(
    nonEmptyBatch([...effectStatements, bumpRosterVersion], insertEvent, updateMembership),
  );
  const updated = results[results.length - 1];
  if (Array.isArray(updated) && updated.length > 0) {
    const member = await findWorkspaceMember(
      db,
      profiles,
      workspaceId,
      targetAccountId,
      actorAccountId,
      true,
    );
    if (member) return { ok: true, member };
  }

  const raced = await diagnose();
  if ("ok" in raced) return raced;
  if (raced.currentRole === nextRole) {
    const existing = await findWorkspaceMember(
      db,
      profiles,
      workspaceId,
      targetAccountId,
      actorAccountId,
      true,
    );
    if (existing) return { ok: true, member: existing };
  }
  return { ok: false, reason: "account_deleting" };
}
