import { and, eq, inArray, isNull, ne, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import {
  alwaysAllowSpaceEntitlement,
  type SpaceEntitlement,
} from "../application/space-entitlement.ts";
import type { SpaceMembershipEffects } from "../application/space-membership-effects.ts";
import {
  spaceColorSchema,
  spaceRoleSchema,
  type AssignableSpaceRole,
  type SpaceColor,
  type SpaceMember,
  type SpaceRole,
} from "../contract.ts";
import { serializeRemovedFromSpacePayload } from "../domain/account-notification-payload.ts";
import { roleRefusal } from "../domain/space-roles.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import { checkCanJoinSpace } from "./member-admission.ts";
import { findSpaceMember, viewerRole, type MemberProfiles } from "./member-store.ts";
import {
  accountNotifications,
  spaceMemberEvents,
  spaceMemberships,
  spaceOwnershipTransfers,
  spaces,
} from "./schema.ts";
import type { SpacesDatabase, WriteContext } from "./space-queries.ts";

// Atomic D1 writes for Space membership changes (ADR-0052): removal, leaving, and role changes.
// Every operation runs as a single `db.batch([...])` so membership rows, side-effect statements, and
// `space_member_events` apply together or not at all; none of these operations bump `spaces.version`.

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

export type LeaveSpaceResult =
  | { readonly ok: true; readonly left: boolean }
  | {
      readonly ok: false;
      readonly reason: "not_found" | "owner_cannot_leave" | "account_deleting";
    };

export type SetMemberRoleResult =
  | { readonly ok: true; readonly member: SpaceMember }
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
  db: SpacesDatabase,
  spaceId: string,
  accountId: string,
): Promise<SpaceRole | undefined> {
  const [row] = await db
    .select({ role: spaceMemberships.role })
    .from(spaceMemberships)
    .where(and(eq(spaceMemberships.spaceId, spaceId), eq(spaceMemberships.accountId, accountId)));
  return row ? spaceRoleSchema.parse(row.role) : undefined;
}

/** SQL boolean: `spaceId` is live and, when `ownerAccountId` is set, still owned by that Account. */
function liveSpaceExists(
  db: SpacesDatabase,
  spaceId: string,
  ownerAccountId?: string,
): SQL<boolean> {
  const query = db
    .select({ id: spaces.id })
    .from(spaces)
    .where(
      and(
        eq(spaces.id, spaceId),
        isNull(spaces.deletedAt),
        ownerAccountId === undefined ? undefined : eq(spaces.ownerAccountId, ownerAccountId),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

/** SQL boolean: `accountId` holds an active non-Owner membership in `spaceId` (optionally with `expectedRole`). */
function activeNonOwnerExists(
  db: SpacesDatabase,
  spaceId: string,
  accountId: string,
  expectedRole?: AssignableSpaceRole,
): SQL<boolean> {
  const query = db
    .select({ accountId: spaceMemberships.accountId })
    .from(spaceMemberships)
    .where(
      and(
        eq(spaceMemberships.spaceId, spaceId),
        eq(spaceMemberships.accountId, accountId),
        expectedRole === undefined
          ? ne(spaceMemberships.role, "owner")
          : eq(spaceMemberships.role, expectedRole),
      ),
    );
  return sql<boolean>`exists ${query}`;
}

/** SQL boolean: `reassignTo` is an active Owner or Member in `spaceId` other than `departingAccountId`. */
function validReassignTargetExists(
  db: SpacesDatabase,
  spaceId: string,
  reassignTo: string,
  departingAccountId: string,
): SQL<boolean> {
  if (reassignTo === departingAccountId) return sql<boolean>`0`;
  const query = db
    .select({ accountId: spaceMemberships.accountId })
    .from(spaceMemberships)
    .where(
      and(
        eq(spaceMemberships.spaceId, spaceId),
        eq(spaceMemberships.accountId, reassignTo),
        inArray(spaceMemberships.role, ["owner", "member"]),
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
 * `left` event, and deletes the `space_memberships` row in one D1 batch. Returns true when a membership row was deleted.
 */
async function departMemberBatch(
  db: SpacesDatabase,
  effects: SpaceMembershipEffects,
  params: {
    readonly spaceId: string;
    readonly actorAccountId: string;
    readonly targetAccountId: string;
    readonly kind: "removed" | "left";
    readonly reassignTasksTo: string | null;
    readonly now: number;
    readonly guard: SQL<boolean>;
    /** Space snapshot for writing a `removed_from_space` notification (present on `removed`, omitted on `left`). */
    readonly removedSpace?: { readonly name: string; readonly color: SpaceColor } | undefined;
  },
): Promise<boolean> {
  const {
    spaceId,
    actorAccountId,
    targetAccountId,
    kind,
    reassignTasksTo,
    now,
    guard,
    removedSpace,
  } = params;
  const effectStatements = effects.onMemberDeparting(db, {
    spaceId,
    accountId: targetAccountId,
    reassignTasksTo,
    now,
    guard,
  });
  const notificationStatements: readonly BatchItem<"sqlite">[] =
    kind === "removed" && removedSpace
      ? [
          db.insert(accountNotifications).select(
            db
              .select({
                id: sql`${uuidv7(now)}`.as("id"),
                accountId: spaceMemberships.accountId,
                kind: sql`'removed_from_space'`.as("kind"),
                payload: sql`${serializeRemovedFromSpacePayload({
                  spaceId,
                  spaceName: removedSpace.name,
                  spaceColor: removedSpace.color,
                  actorAccountId,
                })}`.as("payload"),
                readAt: sql`null`.as("read_at"),
                createdAt: sql`${now}`.as("created_at"),
              })
              .from(spaceMemberships)
              .where(
                and(
                  eq(spaceMemberships.spaceId, spaceId),
                  eq(spaceMemberships.accountId, targetAccountId),
                  ne(spaceMemberships.role, "owner"),
                  guard,
                ),
              ),
          ),
        ]
      : [];
  const insertEvent = db.insert(spaceMemberEvents).select(
    db
      .select({
        id: sql`${uuidv7(now)}`.as("id"),
        spaceId: spaceMemberships.spaceId,
        kind: sql`${kind}`.as("kind"),
        actorAccountId: sql`${actorAccountId}`.as("actor_account_id"),
        subjectAccountId: spaceMemberships.accountId,
        subjectEmail: sql`null`.as("subject_email"),
        role: spaceMemberships.role,
        via: sql`null`.as("via"),
        createdAt: sql`${now}`.as("created_at"),
      })
      .from(spaceMemberships)
      .where(
        and(
          eq(spaceMemberships.spaceId, spaceId),
          eq(spaceMemberships.accountId, targetAccountId),
          ne(spaceMemberships.role, "owner"),
          guard,
        ),
      ),
  );
  const deleteMembership = db
    .delete(spaceMemberships)
    .where(
      and(
        eq(spaceMemberships.spaceId, spaceId),
        eq(spaceMemberships.accountId, targetAccountId),
        ne(spaceMemberships.role, "owner"),
        guard,
      ),
    )
    .returning({ accountId: spaceMemberships.accountId });

  const cancelPendingTransfer = db
    .update(spaceOwnershipTransfers)
    .set({ status: "canceled", respondedAt: now })
    .where(
      and(
        eq(spaceOwnershipTransfers.spaceId, spaceId),
        eq(spaceOwnershipTransfers.toAccountId, targetAccountId),
        eq(spaceOwnershipTransfers.status, "pending"),
        guard,
      ),
    );
  const results = await db.batch(
    nonEmptyBatch(
      [...effectStatements, ...notificationStatements, cancelPendingTransfer],
      insertEvent,
      deleteMembership,
    ),
  );
  const deleted = results[results.length - 1];
  return Array.isArray(deleted) && deleted.length > 0;
}

/**
 * Removes `targetAccountId` from `spaceId` (Owner only, ADR-0052). Idempotent when `targetAccountId` is already not a
 * member of the Space (returns `{ ok: true, removed: false }` without writing duplicate events).
 */
export async function removeSpaceMember(
  db: SpacesDatabase,
  effects: SpaceMembershipEffects,
  write: WriteContext,
  input: {
    readonly id: string;
    readonly accountId: string;
    readonly reassignTasksTo?: string | undefined;
  },
): Promise<RemoveMemberResult> {
  const { accountId: actorAccountId, now, accountNotDeleting } = write;
  const { id: spaceId, accountId: targetAccountId, reassignTasksTo } = input;

  const diagnose = async (): Promise<RemoveMemberResult | undefined> => {
    const viewer = await viewerRole(db, actorAccountId, spaceId);
    if (!viewer) return { ok: false, reason: "not_found" };
    const denied = roleRefusal(viewer, "owner");
    if (denied) return { ok: false, reason: denied };
    if (targetAccountId === actorAccountId) return { ok: false, reason: "owner_cannot_leave" };
    const targetRole = await memberRole(db, spaceId, targetAccountId);
    if (!targetRole) return { ok: true, removed: false };
    if (targetRole === "owner") return { ok: false, reason: "owner_cannot_leave" };
    if (reassignTasksTo !== undefined) {
      if (reassignTasksTo === targetAccountId) {
        return { ok: false, reason: "invalid_reassign_target" };
      }
      const targetAssigneeRole = await memberRole(db, spaceId, reassignTasksTo);
      if (targetAssigneeRole !== "owner" && targetAssigneeRole !== "member") {
        return { ok: false, reason: "invalid_reassign_target" };
      }
    }
    return undefined;
  };

  const before = await diagnose();
  if (before) return before;

  const [spaceRow] = await db
    .select({ name: spaces.name, color: spaces.color })
    .from(spaces)
    .where(and(eq(spaces.id, spaceId), isNull(spaces.deletedAt)));
  if (!spaceRow) return { ok: false, reason: "not_found" };

  const reassignGuard =
    reassignTasksTo === undefined
      ? sql<boolean>`1`
      : validReassignTargetExists(db, spaceId, reassignTasksTo, targetAccountId);
  const guard = sql<boolean>`(${liveSpaceExists(db, spaceId, actorAccountId)} and ${accountNotDeleting} and ${activeNonOwnerExists(db, spaceId, targetAccountId)} and ${reassignGuard})`;

  const removed = await departMemberBatch(db, effects, {
    spaceId,
    actorAccountId,
    targetAccountId,
    kind: "removed",
    reassignTasksTo: reassignTasksTo ?? null,
    now,
    guard,
    removedSpace: { name: spaceRow.name, color: spaceColorSchema.parse(spaceRow.color) },
  });
  if (removed) return { ok: true, removed: true };

  const raced = await diagnose();
  return raced ?? { ok: false, reason: "account_deleting" };
}

/**
 * Lets a Member or Guest leave `spaceId` voluntarily (ADR-0052). Refuses the Owner (`owner_cannot_leave`) and hides
 * the Space from non-members (`not_found`). Open Tasks become ownerless.
 */
export async function leaveSpace(
  db: SpacesDatabase,
  effects: SpaceMembershipEffects,
  write: WriteContext,
  spaceId: string,
): Promise<LeaveSpaceResult> {
  const { accountId, now, accountNotDeleting } = write;

  const diagnose = async (): Promise<LeaveSpaceResult | undefined> => {
    const viewer = await viewerRole(db, accountId, spaceId);
    if (!viewer) return { ok: false, reason: "not_found" };
    if (viewer === "owner") return { ok: false, reason: "owner_cannot_leave" };
    return undefined;
  };

  const before = await diagnose();
  if (before) return before;

  const guard = sql<boolean>`(${liveSpaceExists(db, spaceId)} and ${accountNotDeleting} and ${activeNonOwnerExists(db, spaceId, accountId)})`;
  const left = await departMemberBatch(db, effects, {
    spaceId,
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
 * their Bots from the Space in the same D1 batch. Idempotent when the member already has `role`.
 */
export async function setSpaceMemberRole(
  db: SpacesDatabase,
  profiles: MemberProfiles,
  effects: SpaceMembershipEffects,
  write: WriteContext,
  input: {
    readonly id: string;
    readonly accountId: string;
    readonly role: AssignableSpaceRole;
  },
  entitlement: SpaceEntitlement = alwaysAllowSpaceEntitlement,
): Promise<SetMemberRoleResult> {
  const { accountId: actorAccountId, now, accountNotDeleting } = write;
  const { id: spaceId, accountId: targetAccountId, role: nextRole } = input;

  const diagnose = async (): Promise<
    { readonly currentRole: AssignableSpaceRole } | SetMemberRoleResult
  > => {
    const viewer = await viewerRole(db, actorAccountId, spaceId);
    if (!viewer) return { ok: false, reason: "not_found" };
    const denied = roleRefusal(viewer, "owner");
    if (denied) return { ok: false, reason: denied };
    const currentRole = await memberRole(db, spaceId, targetAccountId);
    if (!currentRole) return { ok: false, reason: "not_found" };
    if (currentRole === "owner") return { ok: false, reason: "owner_role_immutable" };
    return { currentRole };
  };

  const before = await diagnose();
  if ("ok" in before) return before;

  if (before.currentRole === nextRole) {
    const existing = await findSpaceMember(
      db,
      profiles,
      spaceId,
      targetAccountId,
      actorAccountId,
      true,
    );
    return existing ? { ok: true, member: existing } : { ok: false, reason: "not_found" };
  }

  const currentRole = before.currentRole;
  if (currentRole === "guest" && nextRole === "member") {
    if (!(await checkCanJoinSpace(db, entitlement, targetAccountId, "member"))) {
      return { ok: false, reason: "join_limit_reached" };
    }
  }
  const guard = sql<boolean>`(${liveSpaceExists(db, spaceId, actorAccountId)} and ${accountNotDeleting} and ${activeNonOwnerExists(db, spaceId, targetAccountId, currentRole)})`;
  const effectStatements: readonly BatchItem<"sqlite">[] =
    currentRole === "member" && nextRole === "guest"
      ? [
          ...effects.onMemberDemotedToGuest(db, {
            spaceId,
            accountId: targetAccountId,
            now,
            guard,
          }),
          db
            .update(spaceOwnershipTransfers)
            .set({ status: "canceled", respondedAt: now })
            .where(
              and(
                eq(spaceOwnershipTransfers.spaceId, spaceId),
                eq(spaceOwnershipTransfers.toAccountId, targetAccountId),
                eq(spaceOwnershipTransfers.status, "pending"),
                guard,
              ),
            ),
        ]
      : [];

  const insertEvent = db.insert(spaceMemberEvents).select(
    db
      .select({
        id: sql`${uuidv7(now)}`.as("id"),
        spaceId: spaceMemberships.spaceId,
        kind: sql`'role_changed'`.as("kind"),
        actorAccountId: sql`${actorAccountId}`.as("actor_account_id"),
        subjectAccountId: spaceMemberships.accountId,
        subjectEmail: sql`null`.as("subject_email"),
        role: sql`${nextRole}`.as("role"),
        via: sql`null`.as("via"),
        createdAt: sql`${now}`.as("created_at"),
      })
      .from(spaceMemberships)
      .where(
        and(
          eq(spaceMemberships.spaceId, spaceId),
          eq(spaceMemberships.accountId, targetAccountId),
          eq(spaceMemberships.role, currentRole),
          guard,
        ),
      ),
  );
  const updateMembership = db
    .update(spaceMemberships)
    .set({ role: nextRole })
    .where(
      and(
        eq(spaceMemberships.spaceId, spaceId),
        eq(spaceMemberships.accountId, targetAccountId),
        eq(spaceMemberships.role, currentRole),
        guard,
      ),
    )
    .returning({ accountId: spaceMemberships.accountId });

  const results = await db.batch(nonEmptyBatch(effectStatements, insertEvent, updateMembership));
  const updated = results[results.length - 1];
  if (Array.isArray(updated) && updated.length > 0) {
    const member = await findSpaceMember(
      db,
      profiles,
      spaceId,
      targetAccountId,
      actorAccountId,
      true,
    );
    if (member) return { ok: true, member };
  }

  const raced = await diagnose();
  if ("ok" in raced) return raced;
  if (raced.currentRole === nextRole) {
    const existing = await findSpaceMember(
      db,
      profiles,
      spaceId,
      targetAccountId,
      actorAccountId,
      true,
    );
    if (existing) return { ok: true, member: existing };
  }
  return { ok: false, reason: "account_deleting" };
}
