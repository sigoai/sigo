import { and, eq, exists, gt, notExists, sql } from "drizzle-orm";

import type { LarkFailure } from "../contract/lark.ts";
import type { AccountService } from "./account-service.ts";
import {
  accountAcceptsRegistration,
  ACCOUNT_SESSION_LIFETIME_SECONDS,
  type AccountsDatabase,
} from "./auth.ts";
import { prepareMobileHandoff } from "./lark-mobile.ts";
import { random, digest } from "./lark-proof.ts";
import type { LarkUser } from "./lark-provider.ts";
import {
  larkApps as apps,
  larkAttempts as attempts,
  larkIdentities as identities,
} from "./lark-schema.ts";
import { accounts, accountSessions } from "./schema.ts";

type Attempt = typeof attempts.$inferSelect;

async function handoff(db: AccountsDatabase, service: AccountService, accountId: string) {
  const token = crypto.randomUUID();
  const now = new Date();
  await db.insert(accountSessions).values({
    id: crypto.randomUUID(),
    accountId,
    token,
    appSession: true,
    createdAt: now,
    updatedAt: now,
    expiresAt: new Date(now.getTime() + ACCOUNT_SESSION_LIFETIME_SECONDS * 1000),
  });
  return service.webHandoff(token);
}

async function signInResult(
  db: AccountsDatabase,
  service: AccountService,
  row: Attempt,
  accountId: string,
) {
  const token = await handoff(db, service, accountId);
  if (row.client.startsWith("lark-mobile:")) return prepareMobileHandoff(db, row, token);
  return { workspace: row.target, handoff: token };
}

export async function finishLogin(
  db: AccountsDatabase,
  service: AccountService,
  row: Attempt,
  connection: string,
  result: LarkFailure | LarkUser,
  verified: (target: string, accountId: string) => Promise<void>,
): Promise<URLSearchParams> {
  const failed = new URLSearchParams({ lark: "failed" });
  const [app] = await db.select().from(apps).where(eq(apps.id, connection));
  if (!app || row.expiresAt <= Date.now()) return failed;
  if (typeof result === "string")
    return result === "cancelled" ? new URLSearchParams({ lark: "cancelled" }) : failed;
  if (result.tenantKey !== app.tenantKey)
    return new URLSearchParams({ lark: "mismatch", company: app.company });
  const [identity] = await db
    .select()
    .from(identities)
    .where(
      and(
        eq(identities.region, row.region),
        eq(identities.appId, row.appId),
        eq(identities.openId, result.openId),
      ),
    );
  const conflict = identity && row.owner && row.owner !== identity.accountId;
  if (!identity || conflict) {
    const owner =
      identity &&
      (
        await db
          .select({ name: accounts.name })
          .from(accounts)
          .where(and(eq(accounts.id, identity.accountId), eq(accounts.deleting, false)))
      )[0];
    if (identity && !owner) return failed;
    const pending = random();
    const browser = row.client.startsWith("lark-mobile:") && !row.owner ? random() : undefined;
    const [saved] = await db
      .update(attempts)
      .set({
        pending: await digest(pending),
        ...(owner && { failure: "identity_taken" }),
        ...(browser && { webProof: await digest(browser) }),
        openId: result.openId,
        tenantKey: result.tenantKey,
        company: app.company,
        name: result.name,
        expiresAt: Date.now() + 3 * 60_000,
      })
      .where(and(eq(attempts.id, row.id), gt(attempts.expiresAt, Date.now())))
      .returning({ id: attempts.id });
    return saved
      ? new URLSearchParams({
          ...(owner ? { lark: "conflict", name: owner.name } : { lark: "choice" }),
          pending,
          company: app.company,
          ...(browser && { mobile: row.id, browser }),
        })
      : failed;
  }
  await db
    .update(identities)
    .set({ tenantKey: result.tenantKey })
    .where(
      and(
        eq(identities.region, row.region),
        eq(identities.appId, row.appId),
        eq(identities.openId, result.openId),
        eq(identities.accountId, identity.accountId),
      ),
    );
  const [claimed] = await db
    .delete(attempts)
    .where(
      and(
        eq(attempts.id, row.id),
        gt(attempts.expiresAt, Date.now()),
        accountAcceptsRegistration(db, identity.accountId),
      ),
    )
    .returning({ id: attempts.id });
  if (!claimed) return failed;
  await verified(row.target, identity.accountId);
  if (row.owner) return new URLSearchParams({ lark: "verified" });
  const signed = await signInResult(db, service, row, identity.accountId);
  return "mobile" in signed ? new URLSearchParams() : new URLSearchParams(signed);
}

export async function decideLark(
  db: AccountsDatabase,
  service: AccountService,
  pending: string,
  browser: string,
  action: "create" | "link" | "switch",
  account: string | undefined,
  connected: (target: string, connection: string) => Promise<boolean>,
  verified: (target: string, accountId: string) => Promise<void>,
): Promise<
  | { handoff: string; workspace: string }
  | { linked: true; workspace?: string }
  | { mobile: string; workspace: string }
  | { conflict: string; pending: string }
  | undefined
> {
  const active = and(
    eq(attempts.intent, "login"),
    eq(attempts.pending, await digest(pending)),
    eq(attempts.webProof, await digest(browser)),
    gt(attempts.expiresAt, Date.now()),
  );
  const [row] = await db.select().from(attempts).where(active);
  if (
    !row?.connection ||
    !row.openId ||
    !row.tenantKey ||
    !row.company ||
    (row.owner && action !== "switch" && (action !== "link" || row.owner !== account)) ||
    !(await connected(row.target, row.connection))
  )
    return;
  const identity = and(
    eq(identities.region, row.region),
    eq(identities.appId, row.appId),
    eq(identities.openId, row.openId),
  );
  const match = db.select({ accountId: identities.accountId }).from(identities).where(identity);
  const [existing] = await match;
  if (action === "switch") {
    if (!existing || row.failure !== "identity_taken") return;
    const [claimed] = await db
      .delete(attempts)
      .where(
        and(
          active,
          accountAcceptsRegistration(db, existing.accountId),
          exists(
            db
              .select()
              .from(identities)
              .where(and(identity, eq(identities.accountId, existing.accountId))),
          ),
        ),
      )
      .returning({ id: attempts.id });
    if (claimed) {
      await verified(row.target, existing.accountId);
      return signInResult(db, service, row, existing.accountId);
    }
    return;
  }
  if (row.failure || (action === "link" && !account)) return;
  const accountId = action === "create" ? crypto.randomUUID() : account;
  if (!accountId) return;
  const now = Date.now();
  const insert = db
    .insert(identities)
    .select(
      db
        .select({
          region: attempts.region,
          appId: attempts.appId,
          openId: sql<string>`${row.openId}`.as("open_id"),
          tenantKey: sql<string>`${row.tenantKey}`.as("tenant_key"),
          accountId: sql<string>`${accountId}`.as("account_id"),
        })
        .from(attempts)
        .where(and(active, accountAcceptsRegistration(db, accountId))),
    )
    .onConflictDoNothing();
  const consume = db
    .delete(attempts)
    .where(
      and(
        active,
        sql`exists ${db
          .select({ accountId: identities.accountId })
          .from(identities)
          .where(and(identity, eq(identities.accountId, accountId)))}`,
      ),
    )
    .returning({ id: attempts.id });
  // The Account, identity and consumption share one D1 transaction. A concurrent link cannot leave an orphan.
  const claimed =
    action === "create"
      ? (
          await db.batch([
            db.insert(accounts).select(
              db
                .select({
                  id: sql<string>`${accountId}`.as("id"),
                  name: sql<string>`${row.name ?? "Lark"}`.as("name"),
                  email: sql<string>`${accountId + "@lark-sub.invalid"}`.as("email"),
                  emailVerified: sql<boolean>`0`.as("email_verified"),
                  image: sql<string | null>`null`.as("image"),
                  deleting: sql<boolean>`0`.as("deleting"),
                  createdAt: sql<Date>`${now}`.as("created_at"),
                  updatedAt: sql<Date>`${now}`.as("updated_at"),
                })
                .from(attempts)
                .where(and(active, notExists(match))),
            ),
            insert,
            consume,
          ])
        )[2]
      : (await db.batch([insert, consume]))[1];
  if (claimed.length) {
    await verified(row.target, accountId);
    return action === "create" || (!row.owner && row.client.startsWith("lark-mobile:"))
      ? signInResult(db, service, row, accountId)
      : { linked: true, ...(row.client !== "verification" && { workspace: row.target }) };
  }
  const [owner] = await db
    .select({ name: accounts.name })
    .from(identities)
    .innerJoin(accounts, eq(accounts.id, identities.accountId))
    .where(and(identity, eq(accounts.deleting, false)));
  if (!owner) return;
  const next = random();
  const [conflict] = await db
    .update(attempts)
    .set({ pending: await digest(next), failure: "identity_taken" })
    .where(active)
    .returning({ id: attempts.id });
  if (conflict) return { conflict: owner.name, pending: next };
}
