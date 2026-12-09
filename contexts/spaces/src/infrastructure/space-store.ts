import { and, asc, count, eq, isNull, ne, sql, type SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import {
  MAX_SPACES_PER_OWNER,
  spaceSchema,
  type CreateSpaceInput,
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
      memberCount: sql<number>`(select count(*) from ${spaceMemberships} where ${spaceMemberships.spaceId} = ${spaces.id})`,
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

/** Why an update of a Space the Account can see did not apply, judged from its current row. */
function refusal(
  current: Space | undefined,
  input: UpdateSpaceInput,
): UpdateSpaceResult | undefined {
  if (!current) return { ok: false, reason: "not_found" };
  if (current.role !== "owner") return { ok: false, reason: "owner_only" };
  if (current.version !== input.version)
    return { ok: false, reason: "version_conflict", latest: current };
  return undefined;
}

/**
 * Replaces a Space's name, key, and color when the Account is its Owner and `version` still matches (optimistic CAS).
 * A key change retires the old key into `space_key_aliases`, and taking back a former key of this Space drops that
 * alias. Every statement in the batch repeats the same guard (version, ownership, live, key free among the Owner's
 * other Spaces, Account eligibility), so either all of them apply or none does.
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
  const before = refusal(await findSpace(db, accountId, update.id), update);
  if (before) return before;
  const taken = ownerKeyTaken(db, accountId, update.key, update.id);
  const guard = and(
    eq(spaces.id, update.id),
    eq(spaces.ownerAccountId, accountId),
    isNull(spaces.deletedAt),
    eq(spaces.version, update.version),
    sql`not ${taken}`,
    accountCanWrite,
  );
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
      .where(and(guard, ne(spaces.key, update.key))),
  );
  const reclaimKey = db
    .delete(spaceKeyAliases)
    .where(
      and(eq(spaceKeyAliases.spaceId, update.id), eq(spaceKeyAliases.key, update.key), applies),
    );
  const write = db
    .update(spaces)
    .set({
      name: update.name,
      key: update.key,
      color: update.color,
      version: sql`${spaces.version} + 1`,
      updatedAt: now,
    })
    .where(guard)
    .returning({ id: spaces.id });
  const diagnose = db.select({ taken: sql<number>`${taken}` }).from(sql`(select 1)`);
  let written;
  try {
    [, , written] = await db.batch([retireOldKey, reclaimKey, write]);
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
