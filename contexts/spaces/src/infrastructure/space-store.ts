import { and, eq, isNull, ne, sql, type SQL } from "drizzle-orm";

import {
  alwaysAllowSpaceEntitlement,
  type SpaceEntitlement,
} from "../application/space-entitlement.ts";
import {
  MAX_SPACES_PER_OWNER,
  type CreateSpaceInput,
  type Space,
  type UpdateSpaceInput,
} from "../contract.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import { checkCanOwnSpace } from "./member-admission.ts";
import { spaceKeyAliases, spaceMemberEvents, spaceMemberships, spaces } from "./schema.ts";
import {
  findSpace,
  liveOwnedCount,
  ownerKeyTaken,
  refusal,
  type SpacesDatabase,
  type WriteContext,
} from "./space-queries.ts";

// D1 writes that create and change Spaces. D1 has no interactive transactions, so every multi-statement write is one
// `db.batch([...])` (an implicit transaction) whose guarded `INSERT ... SELECT ... WHERE` makes checks and writes atomic.
// Delete, restore, and purge live in `space-deletion-store.ts`.

export type CreateSpaceResult =
  | { readonly ok: true; readonly space: Space }
  | { readonly ok: false; readonly reason: "key_taken" | "limit_reached" | "account_deleting" };

export type UpdateSpaceResult =
  | { readonly ok: true; readonly space: Space }
  | {
      readonly ok: false;
      readonly reason:
        | "not_found"
        | "owner_only"
        | "guest_read_only"
        | "key_taken"
        | "account_deleting";
    }
  | { readonly ok: false; readonly reason: "version_conflict"; readonly latest: Space };

const NEVER = sql<boolean>`0`;

// A batch that trips a unique index while the re-read finds the key free lost a race with a row that vanished in
// between (nothing of the batch applied); such a write is retried once, and a second failure is rethrown.

/**
 * Creates a Space, its Owner membership (`via` created), and the Owner's `joined` event in one batch. The live-Space limit, per-Owner key uniqueness (live, deleted,
 * and former keys), and the Account eligibility predicate are evaluated inside the guarded insert, so concurrent
 * creates cannot exceed the limit or share a key; the unique index on `(owner_account_id, key)` is the backstop.
 */
export function createSpace(
  db: SpacesDatabase,
  write: WriteContext,
  space: CreateSpaceInput,
  entitlement: SpaceEntitlement = alwaysAllowSpaceEntitlement,
): Promise<CreateSpaceResult> {
  return createSpaceOnce(db, write, space, entitlement, false);
}

async function createSpaceOnce(
  db: SpacesDatabase,
  context: WriteContext,
  space: CreateSpaceInput,
  entitlement: SpaceEntitlement,
  retried: boolean,
): Promise<CreateSpaceResult> {
  const { accountId, now, accountNotDeleting } = context;
  if (!(await checkCanOwnSpace(db, entitlement, accountId))) {
    const [eligibility] = await db
      .select({ allowed: sql<number>`${accountNotDeleting}` })
      .from(sql`(select 1)`);
    return eligibility?.allowed
      ? { ok: false, reason: "limit_reached" }
      : { ok: false, reason: "account_deleting" };
  }
  const id = uuidv7(now);
  const taken = ownerKeyTaken(db, accountId, space.key);
  const live = liveOwnedCount(db, accountId);
  const insertSpace = db.insert(spaces).select(
    db
      .select({
        id: sql`${id}`.as("id"),
        ownerAccountId: sql`${accountId}`.as("owner_account_id"),
        name: sql`${space.name}`.as("name"),
        key: sql`${space.key}`.as("key"),
        color: sql`${space.color}`.as("color"),
        version: sql`1`.as("version"),
        createdAt: sql`${now}`.as("created_at"),
        updatedAt: sql`${now}`.as("updated_at"),
        deletedAt: sql`null`.as("deleted_at"),
        membersCanInvite: sql`1`.as("members_can_invite"),
      })
      .from(sql`(select 1)`)
      .where(and(sql`${live} < ${MAX_SPACES_PER_OWNER}`, sql`not ${taken}`, accountNotDeleting)),
  );
  const insertOwner = db.insert(spaceMemberships).select(
    db
      .select({
        spaceId: spaces.id,
        accountId: sql`${accountId}`.as("account_id"),
        role: sql`'owner'`.as("role"),
        joinedAt: sql`${now}`.as("joined_at"),
        invitedBy: sql`null`.as("invited_by"),
        via: sql`'created'`.as("via"),
      })
      .from(spaces)
      .where(eq(spaces.id, id)),
  );
  const insertJoined = db.insert(spaceMemberEvents).select(
    db
      .select({
        id: sql`${uuidv7(now)}`.as("id"),
        spaceId: spaces.id,
        kind: sql`'joined'`.as("kind"),
        actorAccountId: sql`${accountId}`.as("actor_account_id"),
        subjectAccountId: sql`${accountId}`.as("subject_account_id"),
        subjectEmail: sql`null`.as("subject_email"),
        role: sql`'owner'`.as("role"),
        via: sql`'created'`.as("via"),
        createdAt: sql`${now}`.as("created_at"),
      })
      .from(spaces)
      .where(eq(spaces.id, id)),
  );
  const diagnose = db
    .select({
      live: sql<number>`${live}`,
      taken: sql<number>`${taken}`,
      allowed: sql<number>`${accountNotDeleting}`,
    })
    .from(sql`(select 1)`);
  let created;
  try {
    [, , , created] = await db.batch([insertSpace, insertOwner, insertJoined, diagnose]);
  } catch (error) {
    // Only a concurrent create racing past the guard can trip the unique index; report it as the key conflict it is.
    const [state] = await diagnose;
    if (state?.taken) return { ok: false, reason: "key_taken" };
    if (retried) throw error;
    return createSpaceOnce(db, context, space, entitlement, true);
  }
  const row = await findSpace(db, accountId, id);
  if (row) return { ok: true, space: row };
  const [state] = created;
  if (!state?.allowed) return { ok: false, reason: "account_deleting" };
  if ((state.live ?? 0) >= MAX_SPACES_PER_OWNER) return { ok: false, reason: "limit_reached" };
  return { ok: false, reason: "key_taken" };
}

/**
 * Changes the given name, key, and color of a Space when the Account is its Owner and `version` still matches
 * (optimistic CAS); omitted fields keep their value. A key change retires the old key into `space_key_aliases`, and
 * taking back a former key of this Space drops that alias; without a key nothing touches the aliases. Every statement
 * in the batch repeats the same guard (version, ownership, live, key free among the Owner's other Spaces, Account
 * eligibility), so either all of them apply or none does.
 */
export function updateSpace(
  db: SpacesDatabase,
  write: WriteContext,
  update: UpdateSpaceInput,
): Promise<UpdateSpaceResult> {
  return updateSpaceOnce(db, write, update, false);
}

async function updateSpaceOnce(
  db: SpacesDatabase,
  context: WriteContext,
  update: UpdateSpaceInput,
  retried: boolean,
): Promise<UpdateSpaceResult> {
  const { accountId, now, accountNotDeleting } = context;
  const { key } = update;
  const before = refusal(await findSpace(db, accountId, update.id), update);
  if (before) return before;
  const taken = key === undefined ? NEVER : ownerKeyTaken(db, accountId, key, update.id);
  const guard = and(
    eq(spaces.id, update.id),
    eq(spaces.ownerAccountId, accountId),
    isNull(spaces.deletedAt),
    eq(spaces.version, update.version),
    sql`not ${taken}`,
    accountNotDeleting,
  );
  const write = db
    .update(spaces)
    .set({
      ...(update.name !== undefined && { name: update.name }),
      ...(key !== undefined && { key }),
      ...(update.color !== undefined && { color: update.color }),
      ...(update.membersCanInvite !== undefined && {
        membersCanInvite: update.membersCanInvite,
      }),
      version: sql`${spaces.version} + 1`,
      updatedAt: now,
    })
    .where(guard)
    .returning({ id: spaces.id });
  const diagnose = db.select({ taken: sql<number>`${taken}` }).from(sql`(select 1)`);
  let written;
  try {
    written =
      key === undefined
        ? await write
        : (await db.batch([...keyChange(db, update.id, key, guard, now), write]))[2];
  } catch (error) {
    // Only a concurrent write racing past the guard can trip a unique index; report it as the key conflict it is.
    const [state] = await diagnose;
    if (state?.taken) return { ok: false, reason: "key_taken" };
    if (retried) throw error;
    return updateSpaceOnce(db, context, update, true);
  }
  const after = await findSpace(db, accountId, update.id);
  if (written.length > 0 && after) return { ok: true, space: after };
  const raced = refusal(after, update);
  if (raced) return raced;
  const [state] = await diagnose;
  return state?.taken
    ? { ok: false, reason: "key_taken" }
    : { ok: false, reason: "account_deleting" };
}

/**
 * Alias bookkeeping for a Space whose key becomes `key`, applied only while `guard` holds: the old key is retired into
 * `space_key_aliases` (when it differs) and a former key the Space takes back leaves the aliases.
 */
function keyChange(
  db: SpacesDatabase,
  spaceId: string,
  key: string,
  guard: SQL | undefined,
  now: number,
) {
  const applies = sql`exists ${db.select({ id: spaces.id }).from(spaces).where(guard)}`;
  const retireOldKey = db.insert(spaceKeyAliases).select(
    db
      .select({
        spaceId: spaces.id,
        ownerAccountId: spaces.ownerAccountId,
        key: spaces.key,
        retiredAt: sql`${now}`.as("retired_at"),
      })
      .from(spaces)
      .where(and(guard, ne(spaces.key, key))),
  );
  const reclaimKey = db
    .delete(spaceKeyAliases)
    .where(and(eq(spaceKeyAliases.spaceId, spaceId), eq(spaceKeyAliases.key, key), applies));
  return [retireOldKey, reclaimKey] as const;
}
