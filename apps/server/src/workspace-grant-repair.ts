import {
  MAX_MEMBERS_PER_WORKSPACE,
  MAX_WORKSPACES_PER_OWNER,
  workspaceRoleSchema,
  workspaceNameSchema,
  workspaceAddressValueSchema,
  workspaceColorSchema,
} from "@sigo/workspaces/contract";
import { z } from "zod";

import { beforeSchema, readGrants } from "./workspace-grant-state.ts";
import { scrubGrants, erasedAccounts } from "./workspace-redaction.ts";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const grantsSchema = beforeSchema.extend({
  id: z.string(),
  version: z.int().positive(),
  rosterVersion: z.int().positive(),
  members: z
    .array(
      z.object({
        accountId: z.string().min(1),
        role: workspaceRoleSchema,
        paused: z.literal(true).optional(),
        verifiedAt: z.int().optional(),
        deadline: z.int().optional(),
      }),
    )
    .max(MAX_MEMBERS_PER_WORKSPACE),
});
export const installSchema = z.object({
  operationId: z.uuid(),
  bindingId: z.string(),
  recoveryGeneration: z.int().positive(),
  grantHash: hash,
  digest: hash,
});
const registrySchema = z.object({
  name: workspaceNameSchema,
  address: workspaceAddressValueSchema.optional(),
  color: workspaceColorSchema,
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
});

export async function captureRegistry(db: D1Database, id: string) {
  const row = await db
    .prepare(
      "SELECT name,address,color,created_at createdAt,updated_at updatedAt FROM workspaces WHERE id=?",
    )
    .bind(id)
    .first();
  return registrySchema.parse(row);
}

export const repairSchema = installSchema.extend({
  supersedes: z.uuid().optional(),
  registry: registrySchema.optional(),
  pointGrantHash: hash,
  pointGrants: grantsSchema,
});
export type GrantInstall = z.input<typeof installSchema>;
export type GrantRepair = Omit<z.input<typeof repairSchema>, "pointGrants" | "registry"> & {
  pointGrants: unknown;
  registry?: unknown;
};
type RepairInput = z.infer<typeof repairSchema>;
type Grants = z.infer<typeof grantsSchema>;

export function repairTarget(sql: SqlStorage, id: string, state: string, input: RepairInput) {
  const anchor = sql
    .exec<{ state: string }>(
      "SELECT state FROM grant_log WHERE hash=? AND event='commit'",
      input.pointGrantHash,
    )
    .toArray()[0];
  if (
    !anchor ||
    input.pointGrants.id !== id ||
    JSON.stringify(
      scrubGrants(grantsSchema.parse(JSON.parse(anchor.state)), erasedAccounts(sql)),
    ) !== JSON.stringify(input.pointGrants)
  )
    throw new Error("Unverified Workspace grant anchor");
  const grants = grantsSchema.parse(JSON.parse(state));
  const owners = grants.members.filter((m) => m.role === "owner");
  if (
    grants.id !== id ||
    owners.length !== 1 ||
    owners[0]?.accountId !== grants.owner ||
    new Set(grants.members.map((m) => m.accountId)).size !== grants.members.length
  )
    throw new Error("Unverified Workspace ownership");
  // Reselection keeps the already repaired authority under isolation.
  return input.supersedes
    ? grants
    : { ...grants, rosterVersion: z.int().parse(grants.rosterVersion + 1) };
}

// The production entitlement allows unlimited joins. Check both operational limits
// against current accounts and other live Workspaces, excluding the affected one.
export async function eligible(
  db: D1Database,
  grants: Pick<Grants, "id" | "owner" | "deletedAt"> & { members: { accountId: string }[] },
) {
  const { id, members, owner, deletedAt } = grants;
  if (members.length > MAX_MEMBERS_PER_WORKSPACE) return false;
  return Boolean(
    await db
      .prepare(`SELECT 1 WHERE
 NOT EXISTS (SELECT 1 FROM workspace_purges WHERE workspace_id=?)
 AND NOT EXISTS (SELECT 1 FROM json_each(?) m WHERE NOT EXISTS
 (SELECT 1 FROM accounts a WHERE a.id=m.value AND a.deleting=0))
 AND (? IS NOT NULL OR (SELECT count(*) FROM workspaces WHERE owner_account_id=? AND id<>? AND deleted_at IS NULL)<?)`)
      .bind(
        id,
        JSON.stringify(members.map((m) => m.accountId)),
        deletedAt,
        owner,
        id,
        MAX_WORKSPACES_PER_OWNER,
      )
      .first(),
  );
}

// Only the independent head supplies authority. Keep intact membership provenance;
// avoid spurious departure triggers when a member merely changed roles.
export async function restoreGrants(
  db: D1Database,
  grants: Grants,
  stamp: RepairInput,
  previousOperation: string | null,
) {
  const { id, owner, key, version, rosterVersion, membersCanInvite, deletedAt } = grants;
  const members = JSON.stringify(grants.members);
  const statements: D1PreparedStatement[] = [];
  const assertChanged = db.prepare(
    "SELECT CASE WHEN changes()<>1 THEN json('Workspace repair conflict') ELSE 1 END",
  );
  if (!(await db.prepare("SELECT 1 FROM workspaces WHERE id=?").bind(id).first())) {
    const row = stamp.registry;
    if (!row) throw new Error("Missing Workspace registry evidence");
    // The initial-route trigger runs on insert. Restore the exact issued binding
    // inside this batch, so no reader can observe an earlier generation.
    statements.push(
      db
        .prepare(`DELETE FROM workspace_routes WHERE workspace_id=? AND operation_id IS ? AND phase='open' AND binding_id=? AND recovery_generation=?
      AND NOT EXISTS(SELECT 1 FROM workspace_purges WHERE workspace_id=?)`)
        .bind(id, previousOperation, stamp.bindingId, stamp.recoveryGeneration, id),
      assertChanged,
      db
        .prepare(`INSERT INTO workspaces(id,owner_account_id,name,key,color,version,roster_version,created_at,updated_at,deleted_at,members_can_invite,address)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,COALESCE(?, (SELECT address FROM workspace_addresses WHERE workspace_id=? ORDER BY rowid DESC LIMIT 1)))`)
        .bind(
          id,
          owner,
          row.name,
          key,
          row.color,
          version,
          rosterVersion,
          row.createdAt,
          row.updatedAt,
          deletedAt,
          Number(membersCanInvite),
          row.address ?? null,
          id,
        ),
      db
        .prepare(
          "UPDATE workspace_routes SET binding_id=?,recovery_generation=?,operation_id=? WHERE workspace_id=?",
        )
        .bind(stamp.bindingId, stamp.recoveryGeneration, previousOperation, id),
    );
  }
  statements.push(
    // Reassert the current address claim through the trigger in the same guarded write.
    db
      .prepare(`UPDATE workspaces SET address=address,owner_account_id=?,key=?,version=?,roster_version=?,members_can_invite=?
 WHERE id=? AND deleted_at IS ? AND NOT EXISTS(SELECT 1 FROM workspace_purges WHERE workspace_id=?)
 AND EXISTS (SELECT 1 FROM workspace_routes WHERE workspace_id=? AND phase='open' AND binding_id=? AND recovery_generation=?)`)
      .bind(
        owner,
        key,
        version,
        rosterVersion,
        Number(membersCanInvite),
        id,
        deletedAt,
        id,
        id,
        stamp.bindingId,
        stamp.recoveryGeneration,
      ),
    // A zero-row compare-and-swap must roll the entire batch back.
    assertChanged,
    db
      .prepare(`UPDATE workspace_invitations SET status='revoked',responded_at=? WHERE workspace_id=? AND status='pending'
      AND id NOT IN (SELECT value FROM json_each(?))`)
      .bind(Date.now(), id, JSON.stringify(grants.invitations.map((i) => i.id))),
    db
      .prepare(`UPDATE workspace_ownership_transfers SET status='canceled',responded_at=? WHERE workspace_id=? AND status='pending'
      AND id NOT IN (SELECT value FROM json_each(?))`)
      .bind(Date.now(), id, JSON.stringify(grants.offers.map((i) => i.id))),
    db
      .prepare(`UPDATE workspace_access_requests SET status='withdrawn',decided_at=? WHERE workspace_id=? AND status='pending'
      AND id NOT IN (SELECT value FROM json_each(?))`)
      .bind(Date.now(), id, JSON.stringify(grants.pending.map((i) => i.id))),
    db
      .prepare("DELETE FROM workspace_invite_links WHERE workspace_id=? AND ?=1")
      .bind(id, Number(!grants.link)),
    db
      .prepare(`DELETE FROM workspace_memberships WHERE workspace_id=? AND account_id NOT IN
 (SELECT json_extract(value,'$.accountId') FROM json_each(?))`)
      .bind(id, members),
    db
      .prepare(
        "UPDATE workspace_memberships SET role='member' WHERE workspace_id=? AND role='owner' AND account_id<>?",
      )
      .bind(id, owner),
    db
      .prepare(`WITH roster AS (SELECT json_extract(value,'$.accountId') account_id,json_extract(value,'$.role') role,json_extract(value,'$.verifiedAt') verified_at,json_extract(value,'$.deadline') verification_deadline,coalesce(json_extract(value,'$.paused'),0) paused FROM json_each(?))
 INSERT INTO workspace_memberships(workspace_id,account_id,role,paused,verified_at,verification_deadline,joined_at,via)
 SELECT ?,r.account_id,r.role,r.paused,r.verified_at,r.verification_deadline,coalesce(m.joined_at,e.created_at),coalesce(m.via,e.via)
 FROM roster r LEFT JOIN workspace_memberships m ON m.workspace_id=? AND m.account_id=r.account_id
 LEFT JOIN workspace_member_events e ON e.id=(SELECT id FROM workspace_member_events
 WHERE workspace_id=? AND kind='joined' AND subject_account_id=r.account_id ORDER BY created_at DESC,id DESC LIMIT 1)
 WHERE true ON CONFLICT(workspace_id,account_id) DO UPDATE SET role=excluded.role,paused=excluded.paused,verified_at=excluded.verified_at,verification_deadline=excluded.verification_deadline`)
      .bind(members, id, id, id),
  );
  statements.push(
    db
      .prepare(
        "UPDATE workspace_lark_apps SET enabled_at=?,auto_join=? WHERE workspace_id=? AND (connection_id=? OR ? IS NULL)",
      )
      .bind(
        grants.verification?.enabledAt ?? null,
        Number(!!grants.verification?.autoJoin),
        id,
        grants.verification?.connectionId ?? "",
        grants.verification?.enabledAt ?? null,
      ),
  );
  await db.batch(statements);
  return verifiedRepairState(db, grants);
}
export async function verifiedRepairState(db: D1Database, grants: Grants) {
  const result = await readGrants(db, grants.id);
  if (
    !result ||
    JSON.stringify(grantsSchema.parse(result)) !== JSON.stringify(grants) ||
    !(await eligible(db, grants))
  )
    throw new Error("Workspace grants differ after repair");
  return JSON.stringify(result);
}
