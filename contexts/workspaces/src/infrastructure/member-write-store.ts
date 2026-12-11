import { and, eq, inArray, isNull, ne, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import {
  alwaysAllowWorkspaceEntitlement,
  type WorkspaceEntitlement,
} from "../application/workspace-entitlement.ts";
import type { WorkspaceMembershipEffects } from "../application/workspace-membership-effects.ts";
import {
  workspaceColorSchema,
  workspaceRoleSchema,
  type AssignableWorkspaceRole,
  type WorkspaceColor,
  type WorkspaceMember,
  type WorkspaceRole,
} from "../contract.ts";
import { serializeRemovedFromWorkspacePayload } from "../domain/account-notification-payload.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import { roleRefusal } from "../domain/workspace-roles.ts";
import { checkCanJoinWorkspace } from "./member-admission.ts";
import { findWorkspaceMember, viewerRole, type MemberProfiles } from "./member-store.ts";
import {
  accountNotifications,
  workspaceMemberEvents,
  workspaceMemberships,
  workspaceOwnershipTransfers,
  workspaces,
} from "./schema.ts";
import type { WorkspacesDatabase, WriteContext } from "./workspace-queries.ts";

// Atomic D1 writes for Workspace membership changes (ADR-0052): removal, leaving, and role changes.
// Every operation runs as a single `db.batch([...])` so membership rows, side-effect statements, and
// `workspace_member_events` apply together or not at all; none of these operations bump `workspaces.version`.

export type RemoveMemberResult =
  | { readonly ok: true; readonly removed: boolean }
  | {
      readonly ok: false;
      readonly reason:
        | "not_found"
        | "owner_only"
        | "guest_read_only"
        | "owner_cannot_leave"
        | "invalid_reassign_target"
        | "account_deleting";
    };

export type LeaveWorkspaceResult =
  | { readonly ok: true; readonly left: boolean }
  | {
      readonly ok: false;
      readonly reason: "not_found" | "owner_cannot_leave" | "account_deleting";
    };

export type SetMemberRoleResult =
  | { readonly ok: true; readonly member: WorkspaceMember }
  | {
      readonly ok: false;
      readonly reason:
        | "not_found"
        | "owner_only"
        | "guest_read_only"
        | "owner_role_immutable"
        | "join_limit_reached"
        | "account_deleting";
    };

async function memberRole(
  db: WorkspacesDatabase,
  workspaceId: string,
  accountId: string,
): Promise<WorkspaceRole | undefined> {
  const [row] = await db
    .select({ role: workspaceMemberships.role })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, accountId),
      ),
    );
  return row ? workspaceRoleSchema.parse(row.role) : undefined;
}

/** SQL boolean: `workspaceId` is live and, when `ownerAccountId` is set, still owned by that Account. */
function liveWorkspaceExists(
  db: WorkspacesDatabase,
  workspaceId: string,
  ownerAccountId?: string,
): SQL<boolean> {
  const query = db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.id, workspaceId),
        isNull(workspaces.deletedAt),
        ownerAccountId === undefined ? undefined : eq(workspaces.ownerAccountId, ownerAccountId),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

/** SQL boolean: `accountId` holds an active non-Owner membership in `workspaceId` (optionally with `expectedRole`). */
function activeNonOwnerExists(
  db: WorkspacesDatabase,
  workspaceId: string,
  accountId: string,
  expectedRole?: AssignableWorkspaceRole,
): SQL<boolean> {
  const query = db
    .select({ accountId: workspaceMemberships.accountId })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, accountId),
        expectedRole === undefined
          ? ne(workspaceMemberships.role, "owner")
          : eq(workspaceMemberships.role, expectedRole),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

/** SQL boolean: `reassignTo` is an active Owner or Member in `workspaceId` other than `departingAccountId`. */
function validReassignTargetExists(
  db: WorkspacesDatabase,
  workspaceId: string,
  reassignTo: string,
  departingAccountId: string,
): SQL<boolean> {
  if (reassignTo === departingAccountId) return sql<boolean>`0`;
  const query = db
    .select({ accountId: workspaceMemberships.accountId })
    .from(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, reassignTo),
        inArray(workspaceMemberships.role, ["owner", "member"]),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

function nonEmptyBatch(
  effects: readonly BatchItem<"sqlite">[],
  insertEvent: BatchItem<"sqlite">,
  mutate: BatchItem<"sqlite">,
): [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]] {
  const [first, ...rest] = effects;
  return first ? [first, ...rest, insertEvent, mutate] : [insertEvent, mutate];
}

/**
 * Shared atomic departure for `members.remove` and `leave`: runs all departing side effects, records the `removed` or
 * `left` event, and deletes the `workspace_memberships` row in one D1 batch. Returns true when a membership row was deleted.
 */
async function departMemberBatch(
  db: WorkspacesDatabase,
  effects: WorkspaceMembershipEffects,
  params: {
    readonly workspaceId: string;
    readonly actorAccountId: string;
    readonly targetAccountId: string;
    readonly kind: "removed" | "left";
    readonly reassignTasksTo: string | null;
    readonly now: number;
    readonly guard: SQL<boolean>;
    /** Workspace snapshot for writing a `removed_from_workspace` notification (present on `removed`, omitted on `left`). */
    readonly removedWorkspace?:
      | { readonly name: string; readonly color: WorkspaceColor }
      | undefined;
  },
): Promise<boolean> {
  const {
    workspaceId,
    actorAccountId,
    targetAccountId,
    kind,
    reassignTasksTo,
    now,
    guard,
    removedWorkspace,
  } = params;
  const effectStatements = effects.onMemberDeparting(db, {
    workspaceId,
    accountId: targetAccountId,
    reassignTasksTo,
    now,
    guard,
  });
  const notificationStatements: readonly BatchItem<"sqlite">[] =
    kind === "removed" && removedWorkspace
      ? [
          db.insert(accountNotifications).select(
            db
              .select({
                id: sql`${uuidv7(now)}`.as("id"),
                accountId: workspaceMemberships.accountId,
                kind: sql`'removed_from_workspace'`.as("kind"),
                payload: sql`${serializeRemovedFromWorkspacePayload({
                  workspaceId,
                  workspaceName: removedWorkspace.name,
                  workspaceColor: removedWorkspace.color,
                  actorAccountId,
                })}`.as("payload"),
                readAt: sql`null`.as("read_at"),
                createdAt: sql`${now}`.as("created_at"),
              })
              .from(workspaceMemberships)
              .where(
                and(
                  eq(workspaceMemberships.workspaceId, workspaceId),
                  eq(workspaceMemberships.accountId, targetAccountId),
                  ne(workspaceMemberships.role, "owner"),
                  guard,
                ),
              ),
          ),
        ]
      : [];
  const insertEvent = db.insert(workspaceMemberEvents).select(
    db
      .select({
        id: sql`${uuidv7(now)}`.as("id"),
        workspaceId: workspaceMemberships.workspaceId,
        kind: sql`${kind}`.as("kind"),
        actorAccountId: sql`${actorAccountId}`.as("actor_account_id"),
        subjectAccountId: workspaceMemberships.accountId,
        subjectEmail: sql`null`.as("subject_email"),
        role: workspaceMemberships.role,
        via: sql`null`.as("via"),
        createdAt: sql`${now}`.as("created_at"),
      })
      .from(workspaceMemberships)
      .where(
        and(
          eq(workspaceMemberships.workspaceId, workspaceId),
          eq(workspaceMemberships.accountId, targetAccountId),
          ne(workspaceMemberships.role, "owner"),
          guard,
        ),
      ),
  );
  const deleteMembership = db
    .delete(workspaceMemberships)
    .where(
      and(
        eq(workspaceMemberships.workspaceId, workspaceId),
        eq(workspaceMemberships.accountId, targetAccountId),
        ne(workspaceMemberships.role, "owner"),
        guard,
      ),
    )
    .returning({ accountId: workspaceMemberships.accountId });

  const cancelPendingTransfer = db
    .update(workspaceOwnershipTransfers)
    .set({ status: "canceled", respondedAt: now })
    .where(
      and(
        eq(workspaceOwnershipTransfers.workspaceId, workspaceId),
        eq(workspaceOwnershipTransfers.toAccountId, targetAccountId),
        eq(workspaceOwnershipTransfers.status, "pending"),
        guard,
      ),
    );
  const bumpRosterVersion = db
    .update(workspaces)
    .set({ rosterVersion: sql`${workspaces.rosterVersion} + 1` })
    .where(and(eq(workspaces.id, workspaceId), guard));
  const results = await db.batch(
    nonEmptyBatch(
      [...effectStatements, ...notificationStatements, cancelPendingTransfer, bumpRosterVersion],
      insertEvent,
      deleteMembership,
    ),
  );
  const deleted = results[results.length - 1];
  return Array.isArray(deleted) && deleted.length > 0;
}

/**
 * Removes `targetAccountId` from `workspaceId` (Owner only, ADR-0052). Idempotent when `targetAccountId` is already not a
 * member of the Workspace (returns `{ ok: true, removed: false }` without writing duplicate events).
 */
export async function removeWorkspaceMember(
  db: WorkspacesDatabase,
  effects: WorkspaceMembershipEffects,
  write: WriteContext,
  input: {
    readonly id: string;
    readonly accountId: string;
    readonly reassignTasksTo?: string | undefined;
  },
): Promise<RemoveMemberResult> {
  const { accountId: actorAccountId, now, accountNotDeleting } = write;
  const { id: workspaceId, accountId: targetAccountId, reassignTasksTo } = input;

  const diagnose = async (): Promise<RemoveMemberResult | undefined> => {
    const viewer = await viewerRole(db, actorAccountId, workspaceId);
    if (!viewer) return { ok: false, reason: "not_found" };
    const denied = roleRefusal(viewer, "owner");
    if (denied) return { ok: false, reason: denied };
    if (targetAccountId === actorAccountId) return { ok: false, reason: "owner_cannot_leave" };
    const targetRole = await memberRole(db, workspaceId, targetAccountId);
    if (!targetRole) return { ok: true, removed: false };
    if (targetRole === "owner") return { ok: false, reason: "owner_cannot_leave" };
    if (reassignTasksTo !== undefined) {
      if (reassignTasksTo === targetAccountId) {
        return { ok: false, reason: "invalid_reassign_target" };
      }
      const targetAssigneeRole = await memberRole(db, workspaceId, reassignTasksTo);
      if (targetAssigneeRole !== "owner" && targetAssigneeRole !== "member") {
        return { ok: false, reason: "invalid_reassign_target" };
      }
    }
    return undefined;
  };

  const before = await diagnose();
  if (before) return before;

  const [workspaceRow] = await db
    .select({ name: workspaces.name, color: workspaces.color })
    .from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), isNull(workspaces.deletedAt)));
  if (!workspaceRow) return { ok: false, reason: "not_found" };

  const reassignGuard =
    reassignTasksTo === undefined
      ? sql<boolean>`1`
      : validReassignTargetExists(db, workspaceId, reassignTasksTo, targetAccountId);
  const guard = sql<boolean>`(${liveWorkspaceExists(db, workspaceId, actorAccountId)} and ${accountNotDeleting} and ${activeNonOwnerExists(db, workspaceId, targetAccountId)} and ${reassignGuard})`;

  const removed = await departMemberBatch(db, effects, {
    workspaceId,
    actorAccountId,
    targetAccountId,
    kind: "removed",
    reassignTasksTo: reassignTasksTo ?? null,
    now,
    guard,
    removedWorkspace: {
      name: workspaceRow.name,
      color: workspaceColorSchema.parse(workspaceRow.color),
    },
  });
  if (removed) return { ok: true, removed: true };

  const raced = await diagnose();
  return raced ?? { ok: false, reason: "account_deleting" };
}

/**
 * Lets a Member or Guest leave `workspaceId` voluntarily (ADR-0052). Refuses the Owner (`owner_cannot_leave`) and hides
 * the Workspace from non-members (`not_found`). Open Tasks become ownerless.
 */
export async function leaveWorkspace(
  db: WorkspacesDatabase,
  effects: WorkspaceMembershipEffects,
  write: WriteContext,
  workspaceId: string,
): Promise<LeaveWorkspaceResult> {
  const { accountId, now, accountNotDeleting } = write;

  const diagnose = async (): Promise<LeaveWorkspaceResult | undefined> => {
    const viewer = await viewerRole(db, accountId, workspaceId);
    if (!viewer) return { ok: false, reason: "not_found" };
    if (viewer === "owner") return { ok: false, reason: "owner_cannot_leave" };
    return undefined;
  };

  const before = await diagnose();
  if (before) return before;

  const guard = sql<boolean>`(${liveWorkspaceExists(db, workspaceId)} and ${accountNotDeleting} and ${activeNonOwnerExists(db, workspaceId, accountId)})`;
  const left = await departMemberBatch(db, effects, {
    workspaceId,
    actorAccountId: accountId,
    targetAccountId: accountId,
    kind: "left",
    reassignTasksTo: null,
    now,
    guard,
  });
  if (left) return { ok: true, left: true };

  const raced = await diagnose();
  return raced ?? { ok: false, reason: "account_deleting" };
}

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
    .set({ role: nextRole })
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
