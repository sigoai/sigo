import { LARK_GRACE_MS as grace } from "@sigo/workspaces/server";
import { and, eq, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";

import type { ApiEnv } from "./api.ts";
import { openDatabase, type Database } from "./database.ts";
import {
  accounts,
  larkApps as apps,
  larkIdentities as identities,
  workspaceLarkApps as bindings,
  workspaceMemberships as members,
  workspaces,
} from "./schema.ts";
import type { WorkspaceGrantLog } from "./workspace-grant-log.ts";
import { snapshotOf } from "./workspace-grant-pause.ts";
import { beforeSchema, readGrants } from "./workspace-grant-state.ts";
import { recoverWorkspace, type RecoveryBindings } from "./workspace-recovery.ts";

type Grants = NonNullable<Awaited<ReturnType<typeof readGrants>>>;
type Change =
  | { owner: string; pending: string[] }
  | { owner: string; autoJoin: boolean }
  | { accountId: string; time: number };

// The Service composes Accounts' company proof with Workspaces' membership. Never
// infer employment from email, a session, or an identity from another app.
export function companyProof(id: string, accountId: string): SQL<boolean> {
  return sql`exists (select 1 from ${bindings} inner join ${apps} on ${apps.id} = ${bindings.connectionId}
    inner join ${identities} on ${identities.region} = ${apps.region} and ${identities.appId} = ${apps.appId}
    and ${identities.tenantKey} = ${apps.tenantKey}
    where ${bindings.workspaceId} = ${id} and ${identities.accountId} = ${accountId})`;
}

function roster(db: Database) {
  return db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      connection: bindings.connectionId,
      enabledAt: bindings.enabledAt,
      company: apps.company,
      accountId: members.accountId,
      displayName: accounts.name,
      verifiedAt: members.verifiedAt,
      deadline: members.verificationDeadline,
      paused: members.paused,
      verified: sql<number>`exists (select 1 from ${identities} where
      ${identities.accountId} = ${members.accountId} and
      ${identities.region} = ${apps.region} and ${identities.appId} = ${apps.appId} and
      ${identities.tenantKey} = ${apps.tenantKey})`,
    })
    .from(workspaces)
    .innerJoin(bindings, eq(bindings.workspaceId, workspaces.id))
    .innerJoin(apps, eq(apps.id, bindings.connectionId))
    .innerJoin(members, and(eq(members.workspaceId, workspaces.id), eq(members.role, "member")))
    .innerJoin(accounts, eq(accounts.id, members.accountId))
    .orderBy(members.accountId);
}

type Person = Awaited<ReturnType<ReturnType<typeof roster>["all"]>>[number];
function status(row: Person) {
  return row.paused ? "paused" : row.verified ? "verified" : "pending";
}

export async function verificationReview(db: Database, id: string) {
  const [app] = await db
    .select({ enabledAt: bindings.enabledAt, autoJoin: bindings.autoJoin })
    .from(bindings)
    .innerJoin(apps, eq(apps.id, bindings.connectionId))
    .where(eq(bindings.workspaceId, id));
  if (!app) return;
  const people = await roster(db).where(eq(workspaces.id, id));
  return {
    enabled: app.enabledAt !== null,
    autoJoin: !!app.autoJoin,
    deadline: app.enabledAt === null ? null : app.enabledAt + grace,
    members: people.map((row) => ({
      accountId: row.accountId,
      name: row.displayName,
      status: status(row),
      deadline: row.deadline ?? undefined,
    })),
  };
}

export async function memberVerificationTarget(db: Database, id: string, accountId: string) {
  const [row] = await roster(db).where(
    and(
      eq(workspaces.id, id),
      eq(members.accountId, accountId),
      isNotNull(bindings.enabledAt),
      isNull(workspaces.deletedAt),
    ),
  );
  return row?.connection;
}

export async function verificationAccess(db: Database, accountId: string) {
  const rows = await roster(db).where(
    and(
      eq(members.accountId, accountId),
      isNotNull(bindings.enabledAt),
      isNull(workspaces.deletedAt),
    ),
  );
  return rows.flatMap((row) =>
    row.enabledAt === null || (row.verifiedAt !== null && !row.paused)
      ? []
      : [
          {
            id: row.id,
            name: row.name,
            company: row.company,
            deadline: row.deadline ?? row.enabledAt + grace,
            status: row.paused ? "paused" : "pending",
            removed: row.paused === 1 && row.verifiedAt !== null,
          },
        ],
  );
}

const intent = z.object({
  verification: z.object({
    connectionId: z.string(),
    enabledAt: z.int(),
    autoJoin: z.literal(true).optional(),
  }),
  members: z.array(
    z.object({
      accountId: z.string(),
      verifiedAt: z.int().optional(),
      paused: z.literal(true).optional(),
    }),
  ),
});

const grantState = z.object({ id: z.string(), ...beforeSchema.shape });

function expectedState(current: z.infer<typeof grantState>, change: z.infer<typeof intent>) {
  const changed = new Map(change.members.map((m) => [m.accountId, m]));
  const rosterChanged = current.members.some(
    (m) => changed.has(m.accountId) && m.paused !== changed.get(m.accountId)?.paused,
  );
  return {
    ...current,
    verification: change.verification,
    rosterVersion: current.rosterVersion + Number(rosterChanged),
    members: current.members.map((m) => {
      const next = changed.get(m.accountId);
      if (!next) return m;
      return {
        accountId: m.accountId,
        role: m.role,
        ...(next.paused && { paused: true as const }),
        ...(next.verifiedAt != null && { verifiedAt: next.verifiedAt }),
      };
    }),
  };
}

async function plan(
  db: Database,
  current: Grants,
  change: Change,
): Promise<z.infer<typeof intent> | undefined> {
  const { id } = current;
  const now = Date.now();
  const [binding] = await db
    .select({ connectionId: bindings.connectionId })
    .from(bindings)
    .innerJoin(apps, eq(apps.id, bindings.connectionId))
    .where(eq(bindings.workspaceId, id));
  if (!binding || current.deletedAt !== null) return;
  if ("autoJoin" in change) {
    const settings = current.verification;
    if (current.owner !== change.owner || settings?.connectionId !== binding.connectionId) return;
    return {
      verification: {
        connectionId: settings.connectionId,
        enabledAt: settings.enabledAt,
        ...(change.autoJoin && { autoJoin: true as const }),
      },
      members: [],
    };
  }
  const people = await roster(db).where(eq(workspaces.id, id));
  if ("owner" in change) {
    const pending = people.filter((p) => !p.verified).map((p) => p.accountId);
    if (
      current.owner !== change.owner ||
      current.verification ||
      JSON.stringify(pending) !== JSON.stringify([...change.pending].sort())
    )
      return;
    return {
      verification: { connectionId: binding.connectionId, enabledAt: now },
      members: people
        .filter((p) => p.verified)
        .map((p) => ({ accountId: p.accountId, verifiedAt: now })),
    };
  }
  const verification = current.verification;
  const person = people.find((p) => p.accountId === change.accountId);
  if (!verification || !person || person.connection !== verification.connectionId) return;
  if (person.verified) {
    if (person.verifiedAt !== null && !person.paused) return;
    return { verification, members: [{ accountId: person.accountId, verifiedAt: now }] };
  }
  if (
    person.paused ||
    (person.verifiedAt === null &&
      change.time < (person.deadline ?? verification.enabledAt + grace))
  )
    return;
  return {
    verification,
    members: [
      {
        accountId: person.accountId,
        paused: true as const,
        verifiedAt: person.verifiedAt ?? undefined,
      },
    ],
  };
}

// An interrupted D1 reply is resolved by comparing the entire post-image, never
// by accepting an arbitrary newer roster. A failed atomic batch leaves the pre-image.
export async function reconcileLark(id: string, log: WorkspaceGrantLog, db: D1Database) {
  const last = await log.latest(id);
  if (!last || last.event !== "intent" || last.operation !== "larkVerification" || !last.subject)
    return;
  const before = grantState.parse(JSON.parse(last.state));
  const next = expectedState(before, intent.parse(JSON.parse(last.subject)));
  const actual = JSON.stringify(await readGrants(db, id));
  if (actual !== last.state && actual !== JSON.stringify(next))
    throw new Error("Unexpected Lark verification change");
  const { operation, actor, subject, token } = last;
  await log.append(id, last, { operation, actor, subject, token, event: "commit", state: actual });
}

export async function changeVerification(
  id: string,
  request: Change,
  log: WorkspaceGrantLog,
  storage: DurableObjectStorage,
  env: RecoveryBindings,
) {
  const { DB } = env;
  await reconcileLark(id, log, DB);
  const last = await log.latest(id);
  const current = await readGrants(DB, id);
  if (!current || last?.event !== "commit" || last.state !== JSON.stringify(current)) return null;
  const route = await recoverWorkspace(storage, env, id, { type: "status" }, async () => null);
  if (route?.phase !== "open") return null;
  const change = await plan(openDatabase(DB), current, request);
  if (!change) return "owner" in request ? null : snapshotOf(current);
  const next = expectedState(current, change);
  // Arm recovery before D1 can commit. The sweep skips already reconciled Members,
  // so an interrupted reply or roster push needs its own durable wake-up.
  if (next.rosterVersion !== current.rosterVersion && (await storage.getAlarm()) === null)
    await storage.setAlarm(Date.now() + 2000);
  const event = {
    operation: "larkVerification",
    actor: "owner" in request ? request.owner : null,
    subject: JSON.stringify(change),
    token: crypto.randomUUID(),
  };
  await log.append(id, last, { ...event, event: "intent", state: last.state });
  const { connectionId, enabledAt } = change.verification;
  const checked = DB.prepare(
    "SELECT CASE WHEN changes()<>1 THEN json('Lark verification changed') ELSE 1 END",
  );
  const statements = [
    DB.prepare(
      "UPDATE workspace_lark_apps SET enabled_at=?, auto_join=? WHERE workspace_id=? AND connection_id=? AND enabled_at IS ? AND auto_join=?",
    ).bind(
      enabledAt,
      Number(!!change.verification.autoJoin),
      id,
      connectionId,
      current.verification?.enabledAt ?? null,
      Number(!!current.verification?.autoJoin),
    ),
    checked,
    DB.prepare(
      "UPDATE workspaces SET roster_version=? WHERE id=? AND roster_version=? AND deleted_at IS NULL",
    ).bind(next.rosterVersion, id, current.rosterVersion),
    checked,
  ];
  // Check the proof in the same transaction as the pause, even if a callback
  // or a sign-in method removal races the earlier read.
  const proof = DB.prepare(`SELECT CASE WHEN EXISTS (
    SELECT 1 FROM workspace_lark_apps b JOIN lark_apps a ON a.id=b.connection_id
    JOIN workspace_memberships m ON m.workspace_id=b.workspace_id AND m.role='member'
    WHERE b.workspace_id=? AND (? IS NULL OR m.account_id=?) AND
      (EXISTS (SELECT 1 FROM lark_identities i WHERE i.account_id=m.account_id AND
        i.region=a.region AND i.app_id=a.app_id AND i.tenant_key=a.tenant_key))
        <> (m.account_id IN (SELECT value FROM json_each(?)))
    ) THEN json('Lark proof changed') ELSE 1 END`);
  const target = "owner" in request ? null : request.accountId;
  if (!("autoJoin" in request))
    statements.push(
      proof.bind(
        id,
        target,
        target,
        JSON.stringify(change.members.filter((m) => !m.paused).map((m) => m.accountId)),
      ),
    );
  for (const member of change.members) {
    statements.push(
      DB.prepare(
        "UPDATE workspace_memberships SET paused=?, verified_at=?, verification_deadline=NULL WHERE workspace_id=? AND account_id=? AND role='member'",
      ).bind(Number(!!member.paused), member.verifiedAt ?? null, id, member.accountId),
      checked,
    );
    if (member.paused) {
      statements.push(
        DB.prepare(`INSERT INTO account_notifications(id,account_id,kind,payload,created_at)
        SELECT ?,w.owner_account_id,'member_paused',
          json_object('workspaceId',w.id,'workspaceName',w.name,'workspaceColor',w.color,
            'actorAccountId',a.id,'actorName',a.name),?
        FROM workspaces w JOIN accounts a ON a.id=? WHERE w.id=?`).bind(
          crypto.randomUUID(),
          Date.now(),
          member.accountId,
          id,
        ),
      );
    }
  }
  try {
    await DB.batch(statements);
  } finally {
    await reconcileLark(id, log, DB);
  }
  return snapshotOf(next);
}

export async function enableVerification(
  env: ApiEnv,
  id: string,
  owner: string,
  pending: string[],
) {
  const result = await env.WORKSPACE_GRANTS.getByName(id).verifyLark(id, { owner, pending });
  if (!result) return;
  return verificationReview(openDatabase(env.DB), id);
}

function affected(db: Database, accountId: string, region: string, appId: string) {
  return db
    .select({ id: workspaces.id, name: workspaces.name })
    .from(workspaces)
    .innerJoin(bindings, eq(bindings.workspaceId, workspaces.id))
    .innerJoin(apps, eq(apps.id, bindings.connectionId))
    .innerJoin(members, eq(members.workspaceId, workspaces.id))
    .where(
      and(
        eq(members.accountId, accountId),
        eq(members.role, "member"),
        eq(members.paused, 0),
        isNull(workspaces.deletedAt),
        isNotNull(bindings.enabledAt),
        eq(apps.region, region),
        eq(apps.appId, appId),
        sql`(${members.verifiedAt} is not null or exists (select 1 from ${identities}
        where ${identities.accountId} = ${members.accountId} and ${identities.region} = ${apps.region}
        and ${identities.appId} = ${apps.appId} and ${identities.tenantKey} = ${apps.tenantKey}))`,
      ),
    )
    .orderBy(workspaces.id);
}

export function larkRemovalImpact(env: ApiEnv, accountId: string, region: string, appId: string) {
  return affected(openDatabase(env.DB), accountId, region, appId).all();
}

export function larkRemovalGuard(
  db: Database,
  accountId: string,
  region: string,
  appId: string,
  expectedIds: string[],
): SQL {
  const rows = affected(db, accountId, region, appId);
  return sql`(select json_group_array(id) from (${rows})) = ${JSON.stringify([...expectedIds].sort())}`;
}

export async function reconcileMember(env: ApiEnv, id: string, accountId: string, time: number) {
  if (!(await env.WORKSPACE_GRANTS.getByName(id).verifyLark(id, { accountId, time })))
    throw new Error("Retry Workspace verification");
}

export async function suspendAfterLarkRemoval(
  env: ApiEnv,
  accountId: string,
  region: string,
  appId: string,
) {
  const rows = await larkRemovalImpact(env, accountId, region, appId);
  await Promise.all(rows.map(({ id }) => reconcileMember(env, id, accountId, Date.now())));
}

export async function sweepVerification(env: ApiEnv, time: number) {
  const rows = await roster(openDatabase(env.DB)).where(
    and(isNotNull(bindings.enabledAt), isNull(workspaces.deletedAt)),
  );
  const failures: unknown[] = [];
  for (const row of rows) {
    if (row.enabledAt === null) continue;
    const due = row.verifiedAt !== null || (row.deadline ?? row.enabledAt + grace) <= time;
    if (row.verified ? !row.paused && row.verifiedAt !== null : row.paused || !due) continue;
    try {
      await reconcileMember(env, row.id, row.accountId, time);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, "Lark verification sweep failed");
}
