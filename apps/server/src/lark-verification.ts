import { LARK_GRACE_MS as grace } from "@sigo/workspaces/server";
import { and, eq, isNotNull, isNull, sql, type SQL } from "drizzle-orm";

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

// The Service composes Accounts' company proof with Workspaces' membership. Never
// infer employment from email, a session, or an identity from another app.
export function companyProof(id: string, accountId: string): SQL<boolean> {
  return sql`exists (select 1 from ${bindings} inner join ${apps} on ${apps.id} = ${bindings.connectionId}
    inner join ${identities} on ${identities.region} = ${apps.region} and ${identities.appId} = ${apps.appId}
    and ${identities.tenantKey} = ${apps.tenantKey}
    where ${bindings.workspaceId} = ${id} and ${identities.accountId} = ${accountId})`;
}

export function roster(db: Database) {
  return db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      key: workspaces.key,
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
            key: row.key,
            company: row.company,
            deadline: row.deadline ?? row.enabledAt + grace,
            status: row.paused ? "paused" : "pending",
            removed: row.paused === 1 && row.verifiedAt !== null,
          },
        ],
  );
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
  const db = openDatabase(env.DB);
  const expired = await db
    .select({ id: bindings.workspaceId, connection: bindings.connectionId })
    .from(bindings)
    .innerJoin(workspaces, eq(workspaces.id, bindings.workspaceId))
    .where(and(isNull(workspaces.deletedAt), sql`${bindings.removeAt}<=${time}`));
  const failures: unknown[] = [];
  for (const { id, connection } of expired) {
    try {
      await env.WORKSPACE_GRANTS.getByName(id).verifyLark(id, {
        action: "remove",
        connection,
        time,
      });
    } catch (error) {
      failures.push(error);
    }
  }
  const rows = await roster(db).where(
    and(isNotNull(bindings.enabledAt), isNull(workspaces.deletedAt)),
  );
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
