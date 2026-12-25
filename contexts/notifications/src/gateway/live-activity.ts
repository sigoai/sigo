import { and, eq, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";

import { liveActivityInstallationSchema, type LiveActivityRegistered } from "../contract.ts";
import { failure, json, parse } from "./expo.ts";
import type { PushGatewayDatabase } from "./handler.ts";
import {
  readLiveActivityReport,
  refreshInstallationLiveActivity,
  refreshLiveActivities,
  type LiveActivityGatewayOptions,
} from "./live-activity-refresh.ts";
import {
  liveActivityInstallations,
  liveActivityReports,
  pushCredentialReports,
  pushInstallations,
} from "./schema.ts";

/** Retention cutoff for expired reports: well past TTL, purely to garbage-collect stale rows. */
const REPORT_RETENTION_MS = 24 * 60 * 60 * 1000;

export * from "./live-activity-refresh.ts";

/** Signature-verified environment `PUT` / `DELETE live-activity`: store or delete this computer's report, then recompute its account. */
export async function handleLiveActivityReport(
  request: Request,
  environmentId: string,
  accountId: string,
  body: string,
  options: LiveActivityGatewayOptions,
): Promise<Response> {
  const { db } = options;
  const now = options.now?.() ?? Date.now();
  if (request.method === "DELETE") {
    await db
      .delete(liveActivityReports)
      .where(eq(liveActivityReports.environmentId, environmentId));
  } else if (request.method === "PUT") {
    const row = readLiveActivityReport(body, now);
    if (!row) return failure("invalid_request", 400);
    await db
      .insert(liveActivityReports)
      .values({ environmentId, ...row })
      .onConflictDoUpdate({ target: liveActivityReports.environmentId, set: row });
  } else return new Response(null, { status: 405 });
  await refreshLiveActivities(accountId, options);
  return json({ reported: true });
}

/**
 * Phone `PUT` / `DELETE` for an installation: `accountId` comes from the account session; phones on a self-hosted service authenticate via installation secret with `accountId = null`.
 * If the same installation changes account (or switches between official and self-hosted), previous Live Activity state is discarded.
 * A new update token indicates a fresh Live Activity: clear last sent state so the current counts are pushed immediately.
 * `PUT` responds with `active`: false when the gateway considers the Live Activity ended or counts zeroed, so the app can end it locally on foreground.
 */
export async function handleLiveActivityInstallation(
  request: Request,
  account: { id: string; canRegister: SQL<boolean> } | null,
  installation: string,
  body: string,
  options: LiveActivityGatewayOptions,
): Promise<Response> {
  const { db } = options;
  const accountId = account?.id ?? null;
  const now = options.now?.() ?? Date.now();
  const owned = eq(liveActivityInstallations.installation, installation);
  const [existing] = await db.select().from(liveActivityInstallations).where(owned).limit(1);
  const mine = existing?.accountId === accountId ? existing : undefined;
  if (request.method === "DELETE") {
    if (mine) await db.delete(liveActivityInstallations).where(owned);
    return json({ revoked: true });
  }
  if (request.method !== "PUT") return new Response(null, { status: 405 });
  const registration = parse(liveActivityInstallationSchema, body);
  if (!registration) return failure("invalid_request", 400);

  const base = {
    accountId,
    apnsEnvironment: registration.apnsEnvironment,
    startToken: registration.startToken ?? mine?.startToken ?? null,
    activityToken: mine?.activityToken ?? null,
    startedAt: mine?.startedAt ?? null,
    sentState: mine?.sentState ?? null,
    frontSeen: mine?.frontSeen ?? null,
    waitingSeen: mine?.waitingSeen ?? 0,
    zeroSince: mine?.zeroSince ?? null,
    updatedAt: new Date(now),
    development: registration.development ?? false,
  };
  if (registration.activity === null) {
    Object.assign(base, { activityToken: null, startedAt: null, sentState: null });
  } else if (registration.activity && registration.activity.token !== base.activityToken) {
    Object.assign(base, {
      activityToken: registration.activity.token,
      startedAt: base.startedAt ?? new Date(now),
      sentState: null,
    });
  }
  const [written] = await db
    .insert(liveActivityInstallations)
    .select(
      db
        .select({
          installation: sql`${installation}`.as("installation"),
          accountId: sql`${base.accountId}`.as("account_id"),
          apnsEnvironment: sql`${base.apnsEnvironment}`.as("apns_environment"),
          startToken: sql`${base.startToken}`.as("start_token"),
          activityToken: sql`${base.activityToken}`.as("activity_token"),
          startedAt: sql`${base.startedAt?.getTime() ?? null}`.as("started_at"),
          sentState: sql`${base.sentState}`.as("sent_state"),
          frontSeen: sql`${base.frontSeen}`.as("front_seen"),
          waitingSeen: sql`${base.waitingSeen}`.as("waiting_seen"),
          zeroSince: sql`${base.zeroSince?.getTime() ?? null}`.as("zero_since"),
          updatedAt: sql`${now}`.as("updated_at"),
          development: sql`${Number(base.development)}`.as("development"),
        })
        .from(sql`(select 1)`)
        .where(account?.canRegister ?? sql`true`),
    )
    .onConflictDoUpdate({ target: liveActivityInstallations.installation, set: base })
    .returning({ installation: liveActivityInstallations.installation });
  if (!written) return json({ error: "session_required" }, 401);
  if (accountId === null) await refreshInstallationLiveActivity(installation, options);
  else await refreshLiveActivities(accountId, options);
  const [current] = await db
    .select({
      startedAt: liveActivityInstallations.startedAt,
      zeroSince: liveActivityInstallations.zeroSince,
    })
    .from(liveActivityInstallations)
    .where(owned)
    .limit(1);
  const registered: LiveActivityRegistered = {
    registered: true,
    active: current?.startedAt != null && current.zeroSince === null,
  };
  return json(registered);
}

/**
 * Periodic sweep: idle timers, 8-hour caps, and expired reports do not trigger requests on their own.
 * Run via Worker cron every few minutes to recompute accounts with active or zeroing Live Activities and clean up expired reports.
 */
export async function sweepLiveActivities(options: LiveActivityGatewayOptions): Promise<void> {
  const { db } = options;
  const now = options.now?.() ?? Date.now();
  const stale = new Date(now - REPORT_RETENTION_MS);
  await db.delete(liveActivityReports).where(lt(liveActivityReports.reportedAt, stale));
  await db.delete(pushCredentialReports).where(lt(pushCredentialReports.reportedAt, stale));
  const pending = await db
    .select({
      installation: liveActivityInstallations.installation,
      accountId: liveActivityInstallations.accountId,
    })
    .from(liveActivityInstallations)
    .where(
      or(
        isNotNull(liveActivityInstallations.startedAt),
        isNotNull(liveActivityInstallations.zeroSince),
      ),
    );
  const accounts = new Set<string>();
  for (const { installation, accountId } of pending) {
    if (accountId === null) await refreshInstallationLiveActivity(installation, options);
    else accounts.add(accountId);
  }
  for (const accountId of accounts) await refreshLiveActivities(accountId, options);
}

/** Account deleted: remove all its installations. Computer reports cascade-delete with EnvironmentLink. */
export async function forgetLiveActivityAccount(
  db: PushGatewayDatabase,
  accountId: string,
): Promise<void> {
  await db
    .delete(liveActivityInstallations)
    .where(eq(liveActivityInstallations.accountId, accountId));
}

/**
 * Delete a push installation on app sign-out (or installation secret rotation): credentials, credential forwards, and reports cascade-delete,
 * and any accountless Live Activity installation is deleted alongside.
 */
export async function forgetPushInstallation(
  db: PushGatewayDatabase,
  installation: string,
): Promise<void> {
  await db.batch([
    db.delete(pushInstallations).where(eq(pushInstallations.installation, installation)),
    db
      .delete(liveActivityInstallations)
      .where(
        and(
          eq(liveActivityInstallations.installation, installation),
          isNull(liveActivityInstallations.accountId),
        ),
      ),
  ]);
}
