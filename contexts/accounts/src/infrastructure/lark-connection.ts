import { symmetricEncrypt } from "better-auth/crypto";
import { and, eq, exists, gt, isNull, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

import type { LarkFailure } from "../contract/lark.ts";
import { accountAcceptsRegistration, type AccountsDatabase } from "./auth.ts";
import { checkLarkApp } from "./lark-provider.ts";
import {
  larkApps as apps,
  larkAttempts as attempts,
  larkIdentities as identities,
} from "./lark-schema.ts";

export async function larkApp(
  db: AccountsDatabase,
  connection: string,
): Promise<{ appId: string; company: string } | null> {
  const [app] = await db
    .select({ appId: apps.appId, company: apps.company })
    .from(apps)
    .where(eq(apps.id, connection));
  return app ?? null;
}

export async function replaceLarkSecret(
  db: AccountsDatabase,
  key: string,
  connection: string,
  secret: string,
  allowed: SQL,
): Promise<LarkFailure | undefined> {
  const [app] = await db.select().from(apps).where(eq(apps.id, connection));
  if (!app) return "failed";
  const error = await checkLarkApp(app.appId, secret);
  if (error) return error;
  const [saved] = await db
    .update(apps)
    .set({ secret: await symmetricEncrypt({ key, data: secret }) })
    .where(and(eq(apps.id, connection), eq(apps.secret, app.secret), allowed))
    .returning({ id: apps.id });
  return saved ? undefined : "failed";
}

// The Service supplies the Workspace guard and binding write. Every statement runs in one D1 batch,
// so even a concurrent setup or owner transfer cannot link an identity without connecting the app.
export async function prepareLarkSetup(
  db: AccountsDatabase,
  owner: string,
  target: string,
  id: string,
  company: string,
  allowed: SQL,
  replace?: string,
): Promise<
  | {
      insertIdentity: BatchItem<"sqlite">;
      insertApp: BatchItem<"sqlite">;
      consume: BatchItem<"sqlite">;
      guard: SQL;
      row: typeof attempts.$inferSelect;
    }
  | undefined
> {
  const eligible = and(
    eq(attempts.id, id),
    eq(attempts.owner, owner),
    eq(attempts.target, target),
    eq(attempts.intent, "setup"),
    replace ? eq(attempts.connection, replace) : isNull(attempts.connection),
    gt(attempts.expiresAt, Date.now()),
    accountAcceptsRegistration(db, owner),
    allowed,
  );
  const [row] = await db.select().from(attempts).where(eligible);
  if (!row?.tenantKey || !row.openId || (row.company && row.company !== company)) return;
  const identity = and(
    eq(identities.region, row.region),
    eq(identities.appId, row.appId),
    eq(identities.openId, row.openId),
  );
  const belongs = exists(
    db
      .select({ accountId: identities.accountId })
      .from(identities)
      .where(and(identity, eq(identities.accountId, owner))),
  );
  const ready = exists(db.select({ id: attempts.id }).from(attempts).where(eligible));
  const guard = sql`(${ready} and ${belongs})`;
  const insertIdentity = db
    .insert(identities)
    .select(
      db
        .select({
          region: attempts.region,
          appId: attempts.appId,
          openId: sql<string>`${row.openId}`.as("open_id"),
          tenantKey: sql<string>`${row.tenantKey}`.as("tenant_key"),
          accountId: attempts.owner,
        })
        .from(attempts)
        .where(eligible),
    )
    .onConflictDoNothing();
  const insertApp = db
    .insert(apps)
    .select(
      db
        .select({
          id: attempts.id,
          region: attempts.region,
          appId: attempts.appId,
          secret: attempts.secret,
          tenantKey: sql<string>`${row.tenantKey}`.as("tenant_key"),
          company: sql<string>`${company}`.as("company"),
        })
        .from(attempts)
        .where(and(eligible, belongs)),
    )
    .returning({ id: apps.id });
  const consume = db
    .delete(attempts)
    .where(
      and(
        eq(attempts.id, id),
        exists(db.select({ id: apps.id }).from(apps).where(eq(apps.id, id))),
      ),
    );
  return { insertIdentity, insertApp, consume, guard, row };
}

export async function confirmLarkSetup(
  db: AccountsDatabase,
  owner: string,
  target: string,
  id: string,
  company: string,
  allowed: SQL,
  bind: (guard: SQL) => BatchItem<"sqlite">,
): Promise<LarkFailure | undefined> {
  const setup = await prepareLarkSetup(db, owner, target, id, company, allowed);
  if (!setup) return "expired";
  const { insertIdentity, insertApp, consume, guard } = setup;
  const [, saved] = await db.batch([insertIdentity, insertApp, bind(guard), consume]);
  return Array.isArray(saved) && saved.length ? undefined : "identity_taken";
}
