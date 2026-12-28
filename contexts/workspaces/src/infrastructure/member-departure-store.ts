import { and, eq, isNull, ne, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import type { WorkspaceMembershipEffects } from "../application/workspace-membership-effects.ts";
import { workspaceColorSchema, type WorkspaceColor } from "../contract.ts";
import { serializeRemovedFromWorkspacePayload } from "../domain/account-notification-payload.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import { roleRefusal } from "../domain/workspace-roles.ts";
import { viewerRole } from "./member-store.ts";
import {
  activeNonOwnerExists,
  liveWorkspaceExists,
  memberRole,
  nonEmptyBatch,
  validReassignTargetExists,
} from "./member-write-guards.ts";
import type { LeaveWorkspaceResult, RemoveMemberResult } from "./member-write-types.ts";
import {
  accountNotifications,
  workspaceMemberEvents,
  workspaceMemberships,
  workspaceMentionSummaries,
  workspaceOwnershipTransfers,
  workspaces,
} from "./schema.ts";
import type { WorkspacesDatabase, WriteContext } from "./workspace-queries.ts";

// Removing a member and leaving a Workspace: one atomic departure batch that runs the departing side
// effects, records the event, and deletes the membership row.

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
  const forgetMentions = db
    .delete(workspaceMentionSummaries)
    .where(
      and(
        eq(workspaceMentionSummaries.workspaceId, workspaceId),
        eq(workspaceMentionSummaries.accountId, targetAccountId),
        guard,
      ),
    );
  const bumpRosterVersion = db
    .update(workspaces)
    .set({ rosterVersion: sql`${workspaces.rosterVersion} + 1` })
    .where(and(eq(workspaces.id, workspaceId), guard));
  const results = await db.batch(
    nonEmptyBatch(
      [
        ...effectStatements,
        ...notificationStatements,
        cancelPendingTransfer,
        forgetMentions,
        bumpRosterVersion,
      ],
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
