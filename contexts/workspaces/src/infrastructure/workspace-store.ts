import { and, eq, isNull, ne, sql, type SQL } from "drizzle-orm";

import {
  alwaysAllowWorkspaceEntitlement,
  type WorkspaceEntitlement,
} from "../application/workspace-entitlement.ts";
import {
  MAX_WORKSPACES_PER_OWNER,
  workspaceAddressFrom,
  type CreateWorkspaceInput,
  type Workspace,
  type UpdateWorkspaceInput,
} from "../contract.ts";
import { uuidv7 } from "../domain/uuidv7.ts";
import { checkCanOwnWorkspace } from "./member-admission.ts";
import {
  workspaceKeyAliases,
  workspaceMemberEvents,
  workspaceMemberships,
  workspaces,
} from "./schema.ts";
import { addressTaken, checkAddress } from "./workspace-address.ts";
import {
  findWorkspace,
  liveOwnedCount,
  ownerKeyTaken,
  refusal,
  type WorkspacesDatabase,
  type WriteContext,
} from "./workspace-queries.ts";

// D1 writes that create and change Workspaces. D1 has no interactive transactions, so every multi-statement write is one
// `db.batch([...])` (an implicit transaction) whose guarded `INSERT ... SELECT ... WHERE` makes checks and writes atomic.
// Delete, restore, and purge live in `workspace-deletion-store.ts`.

type CreateContext = WriteContext & {
  grants: (id: string) => import("../application/grant-control.ts").WorkspaceGrantPort;
};

type AddressConflict = {
  readonly ok: false;
  readonly reason: "address_taken";
  readonly suggestion: string;
};

export type CreateWorkspaceResult =
  | AddressConflict
  | { readonly ok: true; readonly workspace: Workspace }
  | { readonly ok: false; readonly reason: "key_taken" | "limit_reached" | "account_deleting" };

export type UpdateWorkspaceResult =
  | AddressConflict
  | { readonly ok: true; readonly workspace: Workspace }
  | {
      readonly ok: false;
      readonly reason:
        | "not_found"
        | "owner_only"
        | "guest_read_only"
        | "key_taken"
        | "account_deleting";
    }
  | { readonly ok: false; readonly reason: "version_conflict"; readonly latest: Workspace };

const NEVER = sql<boolean>`0`;

/** How often an address that the Service makes may lose a race for its free spelling. */
const ADDRESS_TRIES = 5;

// A batch that trips a unique index while the re-read finds the key free lost a race with a row that vanished in
// between (nothing of the batch applied); such a write is retried once, and a second failure is rethrown.

/**
 * Creates a Workspace, its Owner membership (`via` created), and the Owner's `joined` event in one batch. The live-Workspace limit, per-Owner key uniqueness (live, deleted,
 * and former keys), and the Account eligibility predicate are evaluated inside the guarded insert, so concurrent
 * creates cannot exceed the limit or share a key; the unique index on `(owner_account_id, key)` is the backstop.
 * Without an address it gets the first free one for its name or key.
 */
export async function createWorkspace(
  db: WorkspacesDatabase,
  write: CreateContext,
  workspace: CreateWorkspaceInput,
  entitlement: WorkspaceEntitlement = alwaysAllowWorkspaceEntitlement,
): Promise<CreateWorkspaceResult> {
  const { address } = workspace;
  if (address) return createWorkspaceOnce(db, write, { ...workspace, address }, entitlement, false);
  const wanted = workspaceAddressFrom(workspace.name, workspace.key);
  if (!wanted) throw new Error("A Workspace key always makes an address");
  for (let tries = 1; ; tries++) {
    const { suggestion } = await checkAddress(db, wanted);
    const input = { ...workspace, address: suggestion };
    const result = await createWorkspaceOnce(db, write, input, entitlement, false);
    if (result.ok || result.reason !== "address_taken" || tries === ADDRESS_TRIES) return result;
  }
}

async function createWorkspaceOnce(
  db: WorkspacesDatabase,
  context: CreateContext,
  workspace: CreateWorkspaceInput & { readonly address: string },
  entitlement: WorkspaceEntitlement,
  retried: boolean,
): Promise<CreateWorkspaceResult> {
  const { accountId, now, accountNotDeleting } = context;
  if (!(await checkCanOwnWorkspace(db, entitlement, accountId))) {
    const [eligibility] = await db
      .select({ allowed: sql<number>`${accountNotDeleting}` })
      .from(sql`(select 1)`);
    return eligibility?.allowed
      ? { ok: false, reason: "limit_reached" }
      : { ok: false, reason: "account_deleting" };
  }
  const id = uuidv7(now);
  const taken = ownerKeyTaken(db, accountId, workspace.key);
  const live = liveOwnedCount(db, accountId);
  const occupied = addressTaken(workspace.address);
  const insertWorkspace = db.insert(workspaces).select(
    db
      .select({
        id: sql`${id}`.as("id"),
        ownerAccountId: sql`${accountId}`.as("owner_account_id"),
        address: sql`${workspace.address}`.as("address"),
        name: sql`${workspace.name}`.as("name"),
        key: sql`${workspace.key}`.as("key"),
        color: sql`${workspace.color}`.as("color"),
        version: sql`1`.as("version"),
        rosterVersion: sql`1`.as("roster_version"),
        createdAt: sql`${now}`.as("created_at"),
        updatedAt: sql`${now}`.as("updated_at"),
        deletedAt: sql`null`.as("deleted_at"),
        membersCanInvite: sql`1`.as("members_can_invite"),
      })
      .from(sql`(select 1)`)
      .where(
        and(
          sql`${live} < ${MAX_WORKSPACES_PER_OWNER}`,
          sql`not ${taken}`,
          sql`not ${occupied}`,
          accountNotDeleting,
        ),
      ),
  );
  const insertOwner = db.insert(workspaceMemberships).select(
    db
      .select({
        workspaceId: workspaces.id,
        accountId: sql`${accountId}`.as("account_id"),
        role: sql`'owner'`.as("role"),
        verifiedAt: sql`null`.as("verified_at"),
        verificationDeadline: sql`null`.as("verification_deadline"),
        paused: sql`0`.as("paused"),
        joinedAt: sql`${now}`.as("joined_at"),
        invitedBy: sql`null`.as("invited_by"),
        via: sql`'created'`.as("via"),
      })
      .from(workspaces)
      .where(eq(workspaces.id, id)),
  );
  const insertJoined = db.insert(workspaceMemberEvents).select(
    db
      .select({
        id: sql`${uuidv7(now)}`.as("id"),
        workspaceId: workspaces.id,
        kind: sql`'joined'`.as("kind"),
        actorAccountId: sql`${accountId}`.as("actor_account_id"),
        subjectAccountId: sql`${accountId}`.as("subject_account_id"),
        subjectEmail: sql`null`.as("subject_email"),
        role: sql`'owner'`.as("role"),
        via: sql`'created'`.as("via"),
        createdAt: sql`${now}`.as("created_at"),
      })
      .from(workspaces)
      .where(eq(workspaces.id, id)),
  );
  const diagnose = db
    .select({
      live: sql<number>`${live}`,
      taken: sql<number>`${taken}`,
      allowed: sql<number>`${accountNotDeleting}`,
    })
    .from(sql`(select 1)`);
  const journal = context.grants(id);
  const token = await journal.begin(id, "create", accountId);
  if (!token || token === "busy") throw new Error("Workspace grant identity already used");
  let created;
  try {
    [, , , created] = await db.batch([insertWorkspace, insertOwner, insertJoined, diagnose]);
  } catch (error) {
    // Only a concurrent create racing past the guard can trip the unique index; report it as the key conflict it is.
    const [state] = await diagnose;
    if (state?.taken) return { ok: false, reason: "key_taken" };
    if (retried) throw error;
    return createWorkspaceOnce(db, context, workspace, entitlement, true);
  }
  const row = await findWorkspace(db, accountId, id);
  await journal.finish(id, token, Boolean(row));
  if (row) return { ok: true, workspace: row };
  const [state] = created;
  if (!state?.allowed) return { ok: false, reason: "account_deleting" };
  if ((state.live ?? 0) >= MAX_WORKSPACES_PER_OWNER) return { ok: false, reason: "limit_reached" };
  if (state.taken) return { ok: false, reason: "key_taken" };
  const { suggestion } = await checkAddress(db, workspace.address);
  return { ok: false, reason: "address_taken", suggestion };
}

/**
 * Changes the given name, key, and color of a Workspace when the Account is its Owner and `version` still matches
 * (optimistic CAS); omitted fields keep their value. A key change retires the old key into `workspace_key_aliases`, and
 * taking back a former key of this Workspace drops that alias; without a key nothing touches the aliases. Every statement
 * in the batch repeats the same guard (version, ownership, live, key free among the Owner's other Workspaces, Account
 * eligibility), so either all of them apply or none does.
 */
export function updateWorkspace(
  db: WorkspacesDatabase,
  write: WriteContext,
  update: UpdateWorkspaceInput,
): Promise<UpdateWorkspaceResult> {
  return updateWorkspaceOnce(db, write, update, false);
}

async function updateWorkspaceOnce(
  db: WorkspacesDatabase,
  context: WriteContext,
  update: UpdateWorkspaceInput,
  retried: boolean,
): Promise<UpdateWorkspaceResult> {
  const { accountId, now, accountNotDeleting } = context;
  const { key } = update;
  const before = refusal(await findWorkspace(db, accountId, update.id), update);
  if (before) return before;
  const taken = key === undefined ? NEVER : ownerKeyTaken(db, accountId, key, update.id);
  const occupied = update.address === undefined ? NEVER : addressTaken(update.address, update.id);
  const guard = and(
    eq(workspaces.id, update.id),
    eq(workspaces.ownerAccountId, accountId),
    isNull(workspaces.deletedAt),
    eq(workspaces.version, update.version),
    sql`not ${taken}`,
    sql`not ${occupied}`,
    accountNotDeleting,
  );
  const write = db
    .update(workspaces)
    .set({
      ...(update.address !== undefined && { address: update.address }),
      ...(update.name !== undefined && { name: update.name }),
      ...(key !== undefined && { key }),
      ...(update.color !== undefined && { color: update.color }),
      ...(update.membersCanInvite !== undefined && {
        membersCanInvite: update.membersCanInvite,
      }),
      version: sql`${workspaces.version} + 1`,
      ...(key !== undefined && { rosterVersion: sql`${workspaces.rosterVersion} + 1` }),
      updatedAt: now,
    })
    .where(guard)
    .returning({ id: workspaces.id });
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
    return updateWorkspaceOnce(db, context, update, true);
  }
  const after = await findWorkspace(db, accountId, update.id);
  if (written.length > 0 && after) return { ok: true, workspace: after };
  const raced = refusal(after, update);
  if (raced) return raced;
  const [state] = await diagnose;
  if (state?.taken) return { ok: false, reason: "key_taken" };
  if (update.address) {
    const { available, suggestion } = await checkAddress(db, update.address, update.id);
    if (!available) return { ok: false, reason: "address_taken", suggestion };
  }
  return { ok: false, reason: "account_deleting" };
}

/**
 * Alias bookkeeping for a Workspace whose key becomes `key`, applied only while `guard` holds: the old key is retired into
 * `workspace_key_aliases` (when it differs) and a former key the Workspace takes back leaves the aliases.
 */
function keyChange(
  db: WorkspacesDatabase,
  workspaceId: string,
  key: string,
  guard: SQL | undefined,
  now: number,
) {
  const applies = sql`exists ${db.select({ id: workspaces.id }).from(workspaces).where(guard)}`;
  const retireOldKey = db.insert(workspaceKeyAliases).select(
    db
      .select({
        workspaceId: workspaces.id,
        ownerAccountId: workspaces.ownerAccountId,
        key: workspaces.key,
        retiredAt: sql`${now}`.as("retired_at"),
      })
      .from(workspaces)
      .where(and(guard, ne(workspaces.key, key))),
  );
  const reclaimKey = db
    .delete(workspaceKeyAliases)
    .where(
      and(
        eq(workspaceKeyAliases.workspaceId, workspaceId),
        eq(workspaceKeyAliases.key, key),
        applies,
      ),
    );
  return [retireOldKey, reclaimKey] as const;
}
