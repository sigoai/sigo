import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import {
  deletedSpaceSchema,
  MAX_SPACES_PER_OWNER,
  SPACE_RESTORE_WINDOW_MS,
  spaceRestoreUntil,
  spaceSchema,
  type CreateSpaceInput,
  type DeletedSpace,
  type DeleteSpaceInput,
  type Space,
  type UpdateSpaceInput,
} from "../contract.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import { spaceKeyAliases, spaceMemberships, spaces } from "./schema.ts";

// D1 persistence for Spaces. D1 has no interactive transactions, so every multi-statement write is one
// `db.batch([...])` (an implicit transaction) whose guarded `INSERT ... SELECT ... WHERE` makes checks and writes atomic.

export type SpacesDatabase = DrizzleD1Database<Record<string, unknown>>;

export type CreateSpaceResult =
  | { readonly ok: true; readonly space: Space }
  | { readonly ok: false; readonly reason: "key_taken" | "limit_reached" | "account_unavailable" };

const ALWAYS = sql<boolean>`1`;
const NEVER = sql<boolean>`0`;

/** Members of the Space in the current row, the Owner included. */
const memberCount = sql<number>`(select count(*) from ${spaceMemberships} where ${spaceMemberships.spaceId} = ${spaces.id})`;

/** Space columns as the requesting Account sees them (role from its membership, member count across all members). */
function spaceView(db: SpacesDatabase, accountId: string) {
  return db
    .select({
      id: spaces.id,
      name: spaces.name,
      key: spaces.key,
      color: spaces.color,
      version: spaces.version,
      role: spaceMemberships.role,
      memberCount,
      createdAt: spaces.createdAt,
      updatedAt: spaces.updatedAt,
    })
    .from(spaces)
    .innerJoin(
      spaceMemberships,
      and(eq(spaceMemberships.spaceId, spaces.id), eq(spaceMemberships.accountId, accountId)),
    );
}

/**
 * True when `key` is a current key (live or deleted Space) or a former key of any Space `ownerAccountId` owns.
 * `exceptSpaceId` ignores that Space's own current and former keys, so a Space can take back a key it used before.
 */
function ownerKeyTaken(
  db: SpacesDatabase,
  ownerAccountId: string,
  key: string,
  exceptSpaceId?: string,
): SQL<boolean> {
  const current = db
    .select({ id: spaces.id })
    .from(spaces)
    .where(
      and(
        eq(spaces.ownerAccountId, ownerAccountId),
        eq(spaces.key, key),
        exceptSpaceId === undefined ? undefined : ne(spaces.id, exceptSpaceId),
      ),
    );
  const former = db
    .select({ id: spaceKeyAliases.spaceId })
    .from(spaceKeyAliases)
    .where(
      and(
        eq(spaceKeyAliases.ownerAccountId, ownerAccountId),
        eq(spaceKeyAliases.key, key),
        exceptSpaceId === undefined ? undefined : ne(spaceKeyAliases.spaceId, exceptSpaceId),
      ),
    );
  return sql<boolean>`(exists ${current} or exists ${former})`;
}

function liveOwnedCount(db: SpacesDatabase, ownerAccountId: string) {
  return db
    .select({ value: count() })
    .from(spaces)
    .where(and(eq(spaces.ownerAccountId, ownerAccountId), isNull(spaces.deletedAt)));
}

/**
 * Creates a Space and its Owner membership in one batch. The live-Space limit, per-Owner key uniqueness (live, deleted,
 * and former keys), and the Account eligibility predicate are evaluated inside the guarded insert, so concurrent
 * creates cannot exceed the limit or share a key; the unique index on `(owner_account_id, key)` is the backstop.
 */
export async function createSpace(
  db: SpacesDatabase,
  input: {
    accountId: string;
    space: CreateSpaceInput;
    now: number;
    /** SQL predicate that is false while the Account is being deleted; defaults to always true. */
    accountCanWrite?: SQL<boolean>;
  },
): Promise<CreateSpaceResult> {
  const { accountId, space, now, accountCanWrite = ALWAYS } = input;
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
      })
      .from(sql`(select 1)`)
      .where(and(sql`(${live}) < ${MAX_SPACES_PER_OWNER}`, sql`not ${taken}`, accountCanWrite)),
  );
  const insertOwner = db.insert(spaceMemberships).select(
    db
      .select({
        spaceId: spaces.id,
        accountId: sql`${accountId}`.as("account_id"),
        role: sql`'owner'`.as("role"),
        joinedAt: sql`${now}`.as("joined_at"),
      })
      .from(spaces)
      .where(eq(spaces.id, id)),
  );
  const diagnose = db
    .select({
      live: sql<number>`(${live})`,
      taken: sql<number>`${taken}`,
      allowed: sql<number>`${accountCanWrite}`,
    })
    .from(sql`(select 1)`);
  let results;
  try {
    results = await db.batch([
      insertSpace,
      insertOwner,
      spaceView(db, accountId).where(eq(spaces.id, id)),
      diagnose,
    ]);
  } catch (error) {
    // Only a concurrent create racing past the guard can trip the unique index; report it as the key conflict it is.
    const [state] = await diagnose;
    if (state?.taken) return { ok: false, reason: "key_taken" };
    throw error;
  }
  const [, , [row], [state]] = results;
  if (row) return { ok: true, space: spaceSchema.parse(row) };
  if (!state?.allowed) return { ok: false, reason: "account_unavailable" };
  if ((state.live ?? 0) >= MAX_SPACES_PER_OWNER) return { ok: false, reason: "limit_reached" };
  return { ok: false, reason: "key_taken" };
}

/** Live Spaces the Account is a member of, oldest first. */
export async function listSpaces(db: SpacesDatabase, accountId: string): Promise<Space[]> {
  const rows = await spaceView(db, accountId)
    .where(isNull(spaces.deletedAt))
    .orderBy(asc(spaces.createdAt), asc(spaces.id));
  return rows.map((row) => spaceSchema.parse(row));
}

/** A live Space the Account is a member of, or undefined for non-members, deleted Spaces, and unknown ids alike. */
export async function findSpace(
  db: SpacesDatabase,
  accountId: string,
  spaceId: string,
): Promise<Space | undefined> {
  const [row] = await spaceView(db, accountId).where(
    and(eq(spaces.id, spaceId), isNull(spaces.deletedAt)),
  );
  return row ? spaceSchema.parse(row) : undefined;
}

export type UpdateSpaceResult =
  | { readonly ok: true; readonly space: Space }
  | {
      readonly ok: false;
      readonly reason: "not_found" | "owner_only" | "key_taken" | "account_unavailable";
    }
  | { readonly ok: false; readonly reason: "version_conflict"; readonly latest: Space };

/** Why a versioned write (update or delete) of a Space the Account can see did not apply, judged from its current row. */
function refusal(
  current: Space | undefined,
  input: { readonly version: number },
):
  | { readonly ok: false; readonly reason: "not_found" | "owner_only" }
  | { readonly ok: false; readonly reason: "version_conflict"; readonly latest: Space }
  | undefined {
  if (!current) return { ok: false, reason: "not_found" };
  if (current.role !== "owner") return { ok: false, reason: "owner_only" };
  if (current.version !== input.version)
    return { ok: false, reason: "version_conflict", latest: current };
  return undefined;
}

/**
 * Changes the given name, key, and color of a Space when the Account is its Owner and `version` still matches
 * (optimistic CAS); omitted fields keep their value. A key change retires the old key into `space_key_aliases`, and
 * taking back a former key of this Space drops that alias; without a key nothing touches the aliases. Every statement
 * in the batch repeats the same guard (version, ownership, live, key free among the Owner's other Spaces, Account
 * eligibility), so either all of them apply or none does.
 */
export async function updateSpace(
  db: SpacesDatabase,
  input: {
    accountId: string;
    update: UpdateSpaceInput;
    now: number;
    /** SQL predicate that is false while the Account is being deleted; defaults to always true. */
    accountCanWrite?: SQL<boolean>;
  },
): Promise<UpdateSpaceResult> {
  const { accountId, update, now, accountCanWrite = ALWAYS } = input;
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
    accountCanWrite,
  );
  const write = db
    .update(spaces)
    .set({
      ...(update.name !== undefined && { name: update.name }),
      ...(key !== undefined && { key }),
      ...(update.color !== undefined && { color: update.color }),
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
    throw error;
  }
  const after = await findSpace(db, accountId, update.id);
  if (written.length > 0 && after) return { ok: true, space: after };
  const raced = refusal(after, update);
  if (raced) return raced;
  const [state] = await diagnose;
  return state?.taken
    ? { ok: false, reason: "key_taken" }
    : { ok: false, reason: "account_unavailable" };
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

/** Deleted Spaces `ownerAccountId` owns that also match `where`, as the Owner sees them in Recently deleted. */
function deletedView(db: SpacesDatabase, ownerAccountId: string, where: SQL | undefined) {
  return db
    .select({
      id: spaces.id,
      name: spaces.name,
      key: spaces.key,
      color: spaces.color,
      memberCount,
      deletedAt: spaces.deletedAt,
    })
    .from(spaces)
    .where(and(eq(spaces.ownerAccountId, ownerAccountId), isNotNull(spaces.deletedAt), where));
}

function toDeletedSpace(row: Record<string, unknown> & { deletedAt: number | null }): DeletedSpace {
  const deletedAt = row.deletedAt ?? 0;
  return deletedSpaceSchema.parse({
    ...row,
    deletedAt,
    restoreUntil: spaceRestoreUntil(deletedAt),
  });
}

/** Oldest `deleted_at` that is still inside the restore window at `now`. */
function restorableSince(now: number): number {
  return now - SPACE_RESTORE_WINDOW_MS;
}

/** Spaces the Account owns and deleted that can still be restored at `now`, most recently deleted first. */
export async function listDeletedSpaces(
  db: SpacesDatabase,
  accountId: string,
  now: number,
): Promise<DeletedSpace[]> {
  const rows = await deletedView(db, accountId, gt(spaces.deletedAt, restorableSince(now))).orderBy(
    desc(spaces.deletedAt),
    desc(spaces.id),
  );
  return rows.map(toDeletedSpace);
}

export type DeleteSpaceResult =
  | { readonly ok: true; readonly space: DeletedSpace }
  | { readonly ok: false; readonly reason: "not_found" | "owner_only" | "account_unavailable" }
  | { readonly ok: false; readonly reason: "version_conflict"; readonly latest: Space };

/**
 * Soft-deletes a Space when the Account is its Owner and `version` still matches: sets `deleted_at` and bumps the
 * version. The key and former keys stay reserved, and memberships are kept so a restore is lossless.
 */
export async function deleteSpace(
  db: SpacesDatabase,
  input: {
    accountId: string;
    remove: DeleteSpaceInput;
    now: number;
    /** SQL predicate that is false while the Account is being deleted; defaults to always true. */
    accountCanWrite?: SQL<boolean>;
  },
): Promise<DeleteSpaceResult> {
  const { accountId, remove, now, accountCanWrite = ALWAYS } = input;
  const before = refusal(await findSpace(db, accountId, remove.id), remove);
  if (before) return before;
  const [written] = await db
    .update(spaces)
    .set({ deletedAt: now, version: sql`${spaces.version} + 1`, updatedAt: now })
    .where(
      and(
        eq(spaces.id, remove.id),
        eq(spaces.ownerAccountId, accountId),
        isNull(spaces.deletedAt),
        eq(spaces.version, remove.version),
        accountCanWrite,
      ),
    )
    .returning({ id: spaces.id });
  if (written) {
    const [row] = await deletedView(db, accountId, eq(spaces.id, remove.id));
    if (row) return { ok: true, space: toDeletedSpace(row) };
  }
  const raced = refusal(await findSpace(db, accountId, remove.id), remove);
  return raced ?? { ok: false, reason: "account_unavailable" };
}

export type RestoreSpaceResult =
  | { readonly ok: true; readonly space: Space }
  | {
      readonly ok: false;
      readonly reason:
        | "not_found"
        | "owner_only"
        | "restore_expired"
        | "limit_reached"
        | "account_unavailable";
    };

/** Why restoring a deleted Space did not apply, judged from its row and the requester's membership. */
async function restoreRefusal(
  db: SpacesDatabase,
  accountId: string,
  spaceId: string,
  now: number,
): Promise<RestoreSpaceResult | undefined> {
  const [row] = await db
    .select({ role: spaceMemberships.role, deletedAt: spaces.deletedAt })
    .from(spaces)
    .innerJoin(
      spaceMemberships,
      and(eq(spaceMemberships.spaceId, spaces.id), eq(spaceMemberships.accountId, accountId)),
    )
    .where(and(eq(spaces.id, spaceId), isNotNull(spaces.deletedAt)));
  if (!row || row.deletedAt === null) return { ok: false, reason: "not_found" };
  if (row.role !== "owner") return { ok: false, reason: "owner_only" };
  if (row.deletedAt <= restorableSince(now)) return { ok: false, reason: "restore_expired" };
  return undefined;
}

/**
 * Restores a deleted Space inside the restore window: clears `deleted_at` and bumps the version, leaving name, key,
 * color, and memberships as they were. The live-Space limit applies as it does to create.
 */
export async function restoreSpace(
  db: SpacesDatabase,
  input: {
    accountId: string;
    spaceId: string;
    now: number;
    /** SQL predicate that is false while the Account is being deleted; defaults to always true. */
    accountCanWrite?: SQL<boolean>;
  },
): Promise<RestoreSpaceResult> {
  const { accountId, spaceId, now, accountCanWrite = ALWAYS } = input;
  const before = await restoreRefusal(db, accountId, spaceId, now);
  if (before) return before;
  const live = liveOwnedCount(db, accountId);
  const [written] = await db
    .update(spaces)
    .set({ deletedAt: null, version: sql`${spaces.version} + 1`, updatedAt: now })
    .where(
      and(
        eq(spaces.id, spaceId),
        eq(spaces.ownerAccountId, accountId),
        gt(spaces.deletedAt, restorableSince(now)),
        sql`(${live}) < ${MAX_SPACES_PER_OWNER}`,
        accountCanWrite,
      ),
    )
    .returning({ id: spaces.id });
  const after = written ? await findSpace(db, accountId, spaceId) : undefined;
  if (after) return { ok: true, space: after };
  const raced = await restoreRefusal(db, accountId, spaceId, now);
  if (raced) return raced;
  const [state] = await live;
  return (state?.value ?? 0) >= MAX_SPACES_PER_OWNER
    ? { ok: false, reason: "limit_reached" }
    : { ok: false, reason: "account_unavailable" };
}

/**
 * Removes every row of the Spaces `doomed` selects. Nothing cascades, so memberships and key aliases go first, all in
 * one batch so a Space never survives without its Owner membership or loses its rows halfway.
 */
async function purgeSpaces(db: SpacesDatabase, doomed: SQL, extra?: SQL) {
  const ids = db.select({ id: spaces.id }).from(spaces).where(doomed);
  await db.batch([
    db.delete(spaceMemberships).where(or(inArray(spaceMemberships.spaceId, ids), extra)),
    db.delete(spaceKeyAliases).where(inArray(spaceKeyAliases.spaceId, ids)),
    db.delete(spaces).where(doomed),
  ]);
}

/**
 * Cron sweep: permanently deletes Spaces whose restore window ended at `now`, with their memberships and former keys,
 * which releases those keys for the Owner. Idempotent.
 */
export async function purgeExpiredSpaces(db: SpacesDatabase, now: number): Promise<void> {
  // A live Space has a NULL `deleted_at`, which never compares true.
  await purgeSpaces(db, lte(spaces.deletedAt, restorableSince(now)));
}

/**
 * Account deletion: permanently deletes every Space the Account owns (live or deleted) with all their memberships and
 * former keys, and removes the Account's memberships in other Spaces.
 */
export async function purgeAccountSpaces(db: SpacesDatabase, accountId: string): Promise<void> {
  await purgeSpaces(
    db,
    eq(spaces.ownerAccountId, accountId),
    eq(spaceMemberships.accountId, accountId),
  );
}
