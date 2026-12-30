import { freshSession, prepareLarkSetup } from "@sigo/accounts/server";
import { LARK_GRACE_MS as grace, larkAvailable } from "@sigo/workspaces/server";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { z } from "zod";

import { openDatabase, type Database } from "./database.ts";
import { roster } from "./lark-verification.ts";
import {
  accountNotifications,
  larkAttempts,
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
type Replacement = {
  owner: string;
  action: "replace";
  connection: string;
  session: string;
  attempt: string;
  company: string;
};
type Change =
  | Replacement
  | { action: "remove"; connection: string; time: number }
  | { owner: string; action: "disable"; connection: string }
  | { owner: string; pending: string[] }
  | { owner: string; autoJoin: boolean }
  | { accountId: string; time: number };

const intent = z.object({
  verification: beforeSchema.shape.verification.unwrap().nullable(),
  members: z.array(
    z.object({
      accountId: z.string(),
      verifiedAt: z.int().optional(),
      paused: z.literal(true).optional(),
      deadline: z.int().optional(),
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
    verification: change.verification ?? undefined,
    rosterVersion: current.rosterVersion + Number(rosterChanged),
    members: current.members.map((m) => {
      const next = changed.get(m.accountId);
      if (!next) return m;
      return {
        accountId: m.accountId,
        role: m.role,
        ...(next.paused && { paused: true as const }),
        ...(next.verifiedAt != null && { verifiedAt: next.verifiedAt }),
        ...(next.deadline != null && { deadline: next.deadline }),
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
  if ("action" in change) {
    if (change.action === "remove") {
      if (binding.connectionId !== change.connection) return;
      return { verification: null, members: people.map(({ accountId }) => ({ accountId })) };
    }
    if (change.action === "replace") {
      if (current.owner !== change.owner || binding.connectionId !== change.connection) return;
      return {
        verification: current.verification
          ? { ...current.verification, connectionId: change.attempt, enabledAt: now }
          : null,
        members: people.map(({ accountId }) => ({ accountId })),
      };
    }
    if (current.owner !== change.owner || current.verification?.connectionId !== change.connection)
      return;
    return {
      verification: null,
      members: people.map(({ accountId }) => ({ accountId })),
    };
  }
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
        deadline: person.deadline ?? undefined,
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
  const db = openDatabase(DB);
  const change = await plan(db, current, request);
  if (!change) return "accountId" in request ? snapshotOf(current) : null;
  const replacement = "action" in request && request.action === "replace" ? request : undefined;
  if (replacement) {
    const [previous] = await db
      .select({ id: bindings.connectionId })
      .from(bindings)
      .where(
        and(
          eq(bindings.workspaceId, id),
          eq(bindings.connectionId, replacement.connection),
          isNull(bindings.removeAt),
        ),
      );
    if (!previous) return null;
  }
  const setup =
    replacement &&
    (await prepareLarkSetup(
      db,
      replacement.owner,
      id,
      replacement.attempt,
      replacement.company,
      freshSession(db, replacement.owner, replacement.session),
      replacement.connection,
    ));
  if (replacement && !setup) return null;
  if (setup) {
    const [taken] = await db
      .select({ id: identities.accountId })
      .from(identities)
      .where(
        and(
          eq(identities.region, setup.row.region),
          eq(identities.appId, setup.row.appId),
          eq(identities.openId, setup.row.openId ?? ""),
        ),
      );
    if (taken && taken.id !== replacement?.owner) return null;
  }
  if (setup && change.verification) {
    const proven = await db
      .select({ accountId: identities.accountId })
      .from(identities)
      .where(
        and(
          eq(identities.region, setup.row.region),
          eq(identities.appId, setup.row.appId),
          eq(identities.tenantKey, setup.row.tenantKey ?? ""),
        ),
      );
    const existing = new Set(proven.map((p) => p.accountId));
    const verifiedAt = change.verification.enabledAt;
    change.members = change.members.map((m) =>
      existing.has(m.accountId) ? { ...m, verifiedAt } : m,
    );
  }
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
  const removal = "action" in request && request.action === "remove" ? request : undefined;
  const connectionId =
    removal?.connection ??
    replacement?.connection ??
    change.verification?.connectionId ??
    current.verification?.connectionId;
  const nextConnection = replacement?.attempt ?? connectionId;
  const enabledAt = change.verification?.enabledAt ?? null;
  const checked = db
    .select({ ok: sql`CASE WHEN changes()<>1 THEN json('Lark verification changed') ELSE 1 END` })
    .from(sql`(SELECT 1)`);
  const statements: BatchItem<"sqlite">[] = [
    removal
      ? db
          .delete(bindings)
          .where(
            and(
              eq(bindings.workspaceId, id),
              eq(bindings.connectionId, removal.connection),
              sql`remove_at<=${removal.time}`,
            ),
          )
      : db
          .update(bindings)
          .set({
            connectionId: nextConnection,
            enabledAt,
            autoJoin: Number(!!change.verification?.autoJoin),
          })
          .where(
            and(
              eq(bindings.workspaceId, id),
              eq(bindings.connectionId, connectionId ?? ""),
              sql`enabled_at IS ${current.verification?.enabledAt ?? null}`,
              eq(bindings.autoJoin, Number(!!current.verification?.autoJoin)),
              replacement ? isNull(bindings.removeAt) : larkAvailable(),
            ),
          ),
    checked,
    db
      .update(workspaces)
      .set({ rosterVersion: next.rosterVersion })
      .where(
        and(
          eq(workspaces.id, id),
          eq(workspaces.rosterVersion, current.rosterVersion),
          isNull(workspaces.deletedAt),
        ),
      ),
    checked,
  ];
  // Check the proof in the same transaction as the pause, even if a callback
  // or a sign-in method removal races the earlier read.
  const target = "accountId" in request ? request.accountId : null;
  const verified = JSON.stringify(
    change.members.filter((m) => m.verifiedAt && !m.paused).map((m) => m.accountId),
  );
  const proof = db
    .select({
      ok: sql`CASE WHEN EXISTS (
    SELECT 1 FROM workspace_lark_apps b JOIN lark_apps a ON a.id=b.connection_id
    JOIN workspace_memberships m ON m.workspace_id=b.workspace_id AND m.role='member'
    WHERE b.workspace_id=${id} AND (${target} IS NULL OR m.account_id=${target}) AND
      (EXISTS (SELECT 1 FROM lark_identities i WHERE i.account_id=m.account_id AND
        i.region=a.region AND i.app_id=a.app_id AND i.tenant_key=a.tenant_key))
        <> (m.account_id IN (SELECT value FROM json_each(${verified})))
    ) THEN json('Lark proof changed') ELSE 1 END`,
    })
    .from(sql`(SELECT 1)`);
  if (change.verification && !("autoJoin" in request)) statements.push(proof);
  for (const member of change.members) {
    statements.push(
      db
        .update(members)
        .set({
          paused: Number(!!member.paused),
          verifiedAt: member.verifiedAt ?? null,
          verificationDeadline: member.deadline ?? null,
        })
        .where(
          and(
            eq(members.workspaceId, id),
            eq(members.accountId, member.accountId),
            eq(members.role, "member"),
          ),
        ),
      checked,
    );
    if (member.paused) {
      statements.push(
        db.insert(accountNotifications).select(
          db
            .select({
              id: sql<string>`${crypto.randomUUID()}`.as("id"),
              accountId: workspaces.ownerAccountId,
              kind: sql<string>`'member_paused'`.as("kind"),
              payload:
                sql<string>`json_object('workspaceId',${workspaces.id},'workspaceName',${workspaces.name},'workspaceColor',${workspaces.color},'actorAccountId',${accounts.id},'actorName',${accounts.name})`.as(
                  "payload",
                ),
              readAt: sql<null>`NULL`.as("read_at"),
              createdAt: sql<number>`${Date.now()}`.as("created_at"),
            })
            .from(workspaces)
            .innerJoin(accounts, eq(accounts.id, member.accountId))
            .where(eq(workspaces.id, id)),
        ),
      );
    }
  }
  const previous = replacement?.connection ?? removal?.connection;
  if (previous) {
    statements.push(
      db.delete(larkAttempts).where(eq(larkAttempts.connection, previous)),
      db.delete(apps).where(eq(apps.id, previous)),
    );
  }
  try {
    if (setup) statements.unshift(setup.insertIdentity, setup.insertApp, checked, setup.consume);
    const [first, ...rest] = statements;
    if (!first) return null;
    await db.batch([first, ...rest]);
  } finally {
    await reconcileLark(id, log, DB);
  }
  return snapshotOf(next);
}
