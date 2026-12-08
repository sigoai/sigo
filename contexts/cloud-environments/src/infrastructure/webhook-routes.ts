import { and, eq } from "drizzle-orm";

import type { CloudEnvironmentsDatabase } from "./cloud-runtime-ledger.ts";
import { webhookRoutes } from "./schema.ts";

export interface WebhookRouteRecord {
  routeId: string;
  tokenHash: string;
  accountId: string;
  botId: string;
  environmentId: string;
  ingressPublicKey: string;
  createdAt: number;
  updatedAt: number;
}

function mapRoute(row: typeof webhookRoutes.$inferSelect): WebhookRouteRecord {
  return {
    routeId: row.routeId,
    tokenHash: row.tokenHash,
    accountId: row.accountId,
    botId: row.botId,
    environmentId: row.environmentId,
    ingressPublicKey: row.ingressPublicKey,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
  };
}

export async function registerWebhookRoute(
  db: CloudEnvironmentsDatabase,
  input: {
    routeId: string;
    tokenHash: string;
    accountId: string;
    botId: string;
    environmentId: string;
    ingressPublicKey: string;
  },
  nowMs: number = Date.now(),
): Promise<{ ok: true; route: WebhookRouteRecord } | { ok: false; error: "conflict" }> {
  const nowDate = new Date(nowMs);
  const existingByHash = await db
    .select()
    .from(webhookRoutes)
    .where(eq(webhookRoutes.tokenHash, input.tokenHash))
    .limit(1);
  const hashCollision = existingByHash[0];
  if (hashCollision && hashCollision.routeId !== input.routeId) {
    return { ok: false, error: "conflict" };
  }

  const existingById = await db
    .select()
    .from(webhookRoutes)
    .where(eq(webhookRoutes.routeId, input.routeId))
    .limit(1);
  const idExisting = existingById[0];
  if (idExisting) {
    if (idExisting.accountId !== input.accountId) {
      return { ok: false, error: "conflict" };
    }
    await db
      .update(webhookRoutes)
      .set({
        tokenHash: input.tokenHash,
        botId: input.botId,
        environmentId: input.environmentId,
        ingressPublicKey: input.ingressPublicKey,
        updatedAt: nowDate,
      })
      .where(
        and(eq(webhookRoutes.routeId, input.routeId), eq(webhookRoutes.accountId, input.accountId)),
      );
    const [updated] = await db
      .select()
      .from(webhookRoutes)
      .where(eq(webhookRoutes.routeId, input.routeId))
      .limit(1);
    if (!updated) return { ok: false, error: "conflict" };
    return { ok: true, route: mapRoute(updated) };
  }

  await db.insert(webhookRoutes).values({
    routeId: input.routeId,
    tokenHash: input.tokenHash,
    accountId: input.accountId,
    botId: input.botId,
    environmentId: input.environmentId,
    ingressPublicKey: input.ingressPublicKey,
    createdAt: nowDate,
    updatedAt: nowDate,
  });

  const [created] = await db
    .select()
    .from(webhookRoutes)
    .where(eq(webhookRoutes.routeId, input.routeId))
    .limit(1);
  if (!created) return { ok: false, error: "conflict" };
  return { ok: true, route: mapRoute(created) };
}

export async function findWebhookRouteByTokenHash(
  db: CloudEnvironmentsDatabase,
  tokenHash: string,
): Promise<WebhookRouteRecord | undefined> {
  const [row] = await db
    .select()
    .from(webhookRoutes)
    .where(eq(webhookRoutes.tokenHash, tokenHash))
    .limit(1);
  return row ? mapRoute(row) : undefined;
}

export async function findWebhookRouteById(
  db: CloudEnvironmentsDatabase,
  routeId: string,
): Promise<WebhookRouteRecord | undefined> {
  const [row] = await db
    .select()
    .from(webhookRoutes)
    .where(eq(webhookRoutes.routeId, routeId))
    .limit(1);
  return row ? mapRoute(row) : undefined;
}

/**
 * Atomically repoints a Bot's webhook route to a new `environmentId` and X25519 `ingressPublicKey`
 * during Bot migration without changing the external `hooks.<service>/wh/<token>` URL.
 */
export async function repointWebhookRoute(
  db: CloudEnvironmentsDatabase,
  input: {
    routeId: string;
    accountId: string;
    targetEnvironmentId: string;
    targetIngressPublicKey: string;
  },
  nowMs: number = Date.now(),
): Promise<
  | { ok: true; previousEnvironmentId: string; route: WebhookRouteRecord }
  | { ok: false; error: "not_found" }
> {
  const existing = await findWebhookRouteById(db, input.routeId);
  if (!existing || existing.accountId !== input.accountId) {
    return { ok: false, error: "not_found" };
  }
  const [updated] = await db
    .update(webhookRoutes)
    .set({
      environmentId: input.targetEnvironmentId,
      ingressPublicKey: input.targetIngressPublicKey,
      updatedAt: new Date(nowMs),
    })
    .where(
      and(eq(webhookRoutes.routeId, input.routeId), eq(webhookRoutes.accountId, input.accountId)),
    )
    .returning();
  if (!updated) return { ok: false, error: "not_found" };
  return {
    ok: true,
    previousEnvironmentId: existing.environmentId,
    route: mapRoute(updated),
  };
}

export async function deleteWebhookRoute(
  db: CloudEnvironmentsDatabase,
  routeId: string,
  accountId: string,
): Promise<boolean> {
  const deleted = await db
    .delete(webhookRoutes)
    .where(and(eq(webhookRoutes.routeId, routeId), eq(webhookRoutes.accountId, accountId)))
    .returning({ routeId: webhookRoutes.routeId });
  return deleted.length > 0;
}
