import { environmentLinks } from "@sigo/relay/schema";
import { and, eq, gt, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";

import {
  LIVE_ACTIVITY_ATTRIBUTES_TYPE,
  liveActivityInstallationSchema,
  liveActivityReportSchema,
  type LiveActivityRegistered,
  type LiveActivityState,
} from "../contract.ts";
import type { ApnsClient } from "./apns.ts";
import { failure, json, parse } from "./expo.ts";
import type { PushGatewayDatabase } from "./handler.ts";
import {
  liveActivityInstallations,
  liveActivityReports,
  pushCredentialReports,
  pushCredentials,
  pushInstallations,
} from "./schema.ts";

// Lock-screen Live Activity (ADR-0007): one per account, aggregating all computers. Environments report counts and the leading item sealed per installation;
// phones register push-to-start and update tokens; the gateway aggregates per account, decides start/update/end, and talks directly to APNs.
// Both gateway and APNs see only counts and ciphertexts. Phones signed into a self-hosted service have no official account, so Live Activity aggregates their push credential reports by installation (SIGO-83).

/** Computer reports older than this without a refresh are excluded (prevents stuck counts if Host daemon exits unexpectedly). */
export const LIVE_ACTIVITY_REPORT_TTL_MS: number = 30 * 60 * 1000;
/** End the Live Activity after both Needs you and In progress stay at zero for this long. */
export const LIVE_ACTIVITY_IDLE_END_MS: number = 30 * 60 * 1000;
/** System caps Live Activities at 8 hours; after that, a new request is needed to push-to-start again. */
export const LIVE_ACTIVITY_MAX_MS: number = 8 * 60 * 60 * 1000;
/**
 * `stale-date` sent on start/update: mark the Live Activity stale if no update arrives within this window.
 * After report TTL expires, the gateway stops counting that computer and ends after idle timeout; when the app never sent an update token, the gateway cannot send `end`, so stale-date prevents old counts from lingering.
 */
export const LIVE_ACTIVITY_STALE_MS: number =
  LIVE_ACTIVITY_REPORT_TTL_MS + LIVE_ACTIVITY_IDLE_END_MS;
/** Retention cutoff for expired reports: well past TTL, purely to garbage-collect stale rows. */
const REPORT_RETENTION_MS = 24 * 60 * 60 * 1000;
/** Request body size limit for reports and installation registrations. */
export const MAX_LIVE_ACTIVITY_BODY = 8192;

export interface LiveActivityGatewayOptions {
  db: PushGatewayDatabase;
  /** Undefined when APNs keys are not configured: track state normally without sending pushes. */
  apns: ApnsClient | undefined;
  now?: () => number;
}

type InstallationRow = typeof liveActivityInstallations.$inferSelect;

interface Summary {
  computers: number;
  waiting: number;
  working: number;
  doneToday: number;
  /** Leading item: which computer, when it entered Needs you, and ciphertexts sealed per installation ID. */
  front: { key: string; sealed: Record<string, string> } | null;
}

const sealedSchema = z.record(z.string(), z.string());
const sentWaitingSchema = z.object({ waiting: z.number() });

const reportColumns = {
  waiting: liveActivityReports.waiting,
  working: liveActivityReports.working,
  doneToday: liveActivityReports.doneToday,
  frontSince: liveActivityReports.frontSince,
  frontSealed: liveActivityReports.frontSealed,
};

type ReportRow = { source: string } & {
  [K in keyof typeof reportColumns]: (typeof liveActivityReports.$inferSelect)[K];
};

/** Active reports at this moment for each computer under the account (via EnvironmentLink). */
function accountReports(
  db: PushGatewayDatabase,
  accountId: string,
  now: number,
): Promise<ReportRow[]> {
  return db
    .select({ source: liveActivityReports.environmentId, ...reportColumns })
    .from(liveActivityReports)
    .innerJoin(
      environmentLinks,
      eq(environmentLinks.environmentId, liveActivityReports.environmentId),
    )
    .where(
      and(
        eq(environmentLinks.accountId, accountId),
        gt(liveActivityReports.reportedAt, new Date(now - LIVE_ACTIVITY_REPORT_TTL_MS)),
      ),
    );
}

/** Active reports at this moment for each push credential (each self-hosted computer) of an installation. */
function installationReports(
  db: PushGatewayDatabase,
  installation: string,
  now: number,
): Promise<ReportRow[]> {
  return db
    .select({
      source: pushCredentialReports.registration,
      waiting: pushCredentialReports.waiting,
      working: pushCredentialReports.working,
      doneToday: pushCredentialReports.doneToday,
      frontSince: pushCredentialReports.frontSince,
      frontSealed: pushCredentialReports.frontSealed,
    })
    .from(pushCredentialReports)
    .innerJoin(
      pushCredentials,
      eq(pushCredentials.registration, pushCredentialReports.registration),
    )
    .where(
      and(
        eq(pushCredentials.installation, installation),
        gt(pushCredentialReports.reportedAt, new Date(now - LIVE_ACTIVITY_REPORT_TTL_MS)),
      ),
    );
}

function summarize(reports: ReportRow[]): Summary {
  const summary: Summary = { computers: 0, waiting: 0, working: 0, doneToday: 0, front: null };
  let frontSince = -1;
  for (const report of reports) {
    summary.computers += 1;
    summary.waiting += report.waiting;
    summary.working += report.working;
    summary.doneToday += report.doneToday;
    // Inbox sorts Needs you newest-first, so the leading item is the most recent one.
    if (report.frontSince !== null && report.frontSealed && report.frontSince > frontSince) {
      const sealed = sealedSchema.safeParse(JSON.parse(report.frontSealed));
      if (!sealed.success) continue;
      frontSince = report.frontSince;
      summary.front = { key: `${report.source}\n${report.frontSince}`, sealed: sealed.data };
    }
  }
  return summary;
}

/** Convert a report request body into a row for the reports table; return undefined if invalid. */
export function readLiveActivityReport(
  body: string,
  now: number,
):
  | Pick<
      typeof liveActivityReports.$inferInsert,
      "waiting" | "working" | "doneToday" | "frontSince" | "frontSealed" | "reportedAt"
    >
  | undefined {
  const report = parse(liveActivityReportSchema, body);
  if (!report) return;
  return {
    ...report.counts,
    frontSince: report.front?.since ?? null,
    frontSealed: report.front ? JSON.stringify(report.front.sealed) : null,
    reportedAt: new Date(now),
  };
}

function stateFor(summary: Summary, installation: string): LiveActivityState {
  return {
    computers: summary.computers,
    waiting: summary.waiting,
    working: summary.working,
    doneToday: summary.doneToday,
    front: summary.front?.sealed[installation] ?? null,
  };
}

type Push =
  | { kind: "start"; token: string; priority: 10; payload: object }
  | { kind: "update" | "end"; token: string; priority: 5 | 10; payload: object };

interface Plan {
  push: Push | undefined;
  /** Fields persisted back after push succeeds (or when no push is needed). */
  next: Partial<PlanFields>;
}

type PlanFields = Pick<
  InstallationRow,
  "startedAt" | "activityToken" | "sentState" | "frontSeen" | "waitingSeen" | "zeroSince"
>;

/**
 * Plan what an installation should do right now:
 * - If no Live Activity is active and a new Needs you item appears (leading item changed or count grew), start via push-to-start.
 * - While active, update whenever `content-state` changes: priority 10 if Needs you (count or leading item) changed, priority 5 otherwise.
 * - End after Needs you and In progress stay at zero for 30 minutes; after the 8-hour system cap, treat as ended and wait for the next request.
 */
export function planLiveActivity(row: InstallationRow, summary: Summary, now: number): Plan {
  const state = stateFor(summary, row.installation);
  const frontKey = summary.front?.key ?? null;
  const idle = state.waiting === 0 && state.working === 0;
  const zeroSince = idle ? (row.zeroSince ?? new Date(now)) : null;
  const seen = { frontSeen: frontKey, waitingSeen: state.waiting, zeroSince };
  const started = row.startedAt?.getTime();
  const active = started !== undefined && now < started + LIVE_ACTIVITY_MAX_MS;
  const timestamp = Math.floor(now / 1000);
  const staleDate = timestamp + LIVE_ACTIVITY_STALE_MS / 1000;

  if (!active) {
    // Do not track zeroSince while no Live Activity is active, avoiding unnecessary recalculations during periodic sweeps.
    Object.assign(seen, { zeroSince: null });
    const ended = { startedAt: null, activityToken: null, sentState: null };
    const fresh =
      state.waiting > 0 && (frontKey !== row.frontSeen || state.waiting > row.waitingSeen);
    if (!fresh || !row.startToken) return { push: undefined, next: { ...ended, ...seen } };
    return {
      push: {
        kind: "start",
        token: row.startToken,
        priority: 10,
        payload: {
          aps: {
            timestamp,
            event: "start",
            "content-state": state,
            "stale-date": staleDate,
            "attributes-type": LIVE_ACTIVITY_ATTRIBUTES_TYPE,
            attributes: { installation: row.installation },
            // push-to-start requires an alert or APNs accepts it without starting; copy carries only counts.
            alert: {
              title: "Sigo",
              body: state.waiting === 1 ? "1 item needs you" : `${state.waiting} items need you`,
            },
            "input-push-token": 1,
          },
        },
      },
      next: {
        startedAt: new Date(now),
        activityToken: null,
        sentState: JSON.stringify(state),
        ...seen,
      },
    };
  }

  if (zeroSince && now - zeroSince.getTime() >= LIVE_ACTIVITY_IDLE_END_MS) {
    const ended = { startedAt: null, activityToken: null, sentState: null, ...seen };
    if (!row.activityToken) return { push: undefined, next: ended };
    return {
      push: {
        kind: "end",
        token: row.activityToken,
        priority: 5,
        payload: {
          aps: { timestamp, event: "end", "content-state": state, "dismissal-date": timestamp },
        },
      },
      next: ended,
    };
  }

  const encoded = JSON.stringify(state);
  if (!row.activityToken || encoded === row.sentState) return { push: undefined, next: seen };
  const previous = row.sentState
    ? sentWaitingSchema.safeParse(JSON.parse(row.sentState)).data
    : undefined;
  const waitingChanged = previous?.waiting !== state.waiting || frontKey !== row.frontSeen;
  return {
    push: {
      kind: "update",
      token: row.activityToken,
      priority: waitingChanged ? 10 : 5,
      payload: {
        aps: { timestamp, event: "update", "content-state": state, "stale-date": staleDate },
      },
    },
    next: { sentState: encoded, ...seen },
  };
}

/** Recompute an account's Live Activity and send any required pushes to each installation. */
export async function refreshLiveActivities(
  accountId: string,
  options: LiveActivityGatewayOptions,
): Promise<void> {
  const now = options.now?.() ?? Date.now();
  const rows = await options.db
    .select()
    .from(liveActivityInstallations)
    .where(eq(liveActivityInstallations.accountId, accountId));
  if (!rows.length) return;
  await pushPlans(rows, summarize(await accountReports(options.db, accountId, now)), options, now);
}

/** Recompute Live Activity for an accountless installation (signed into a self-hosted service): counts come from its push credential reports. */
export async function refreshInstallationLiveActivity(
  installation: string,
  options: LiveActivityGatewayOptions,
): Promise<void> {
  const now = options.now?.() ?? Date.now();
  const rows = await options.db
    .select()
    .from(liveActivityInstallations)
    .where(
      and(
        eq(liveActivityInstallations.installation, installation),
        isNull(liveActivityInstallations.accountId),
      ),
    );
  if (!rows.length) return;
  const reports = await installationReports(options.db, installation, now);
  await pushPlans(rows, summarize(reports), options, now);
}

async function pushPlans(
  rows: InstallationRow[],
  summary: Summary,
  options: LiveActivityGatewayOptions,
  now: number,
) {
  const { db, apns } = options;
  for (const row of rows) {
    const plan = planLiveActivity(row, summary, now);
    let next: Partial<InstallationRow> = plan.next;
    if (plan.push && apns) {
      let result;
      try {
        result = await apns.sendLiveActivity(
          {
            environment: row.apnsEnvironment === "production" ? "production" : "sandbox",
            token: plan.push.token,
            priority: plan.push.priority,
            payload: plan.push.payload,
          },
          now,
        );
      } catch {
        // APNs temporarily unreachable: skip persisting so the next report or sweep recomputes and retries.
        continue;
      }
      if (!result.ok) {
        // Token invalidated: for push-to-start, wait for phone re-registration; for update tokens, treat the Live Activity as ended.
        if (plan.push.kind === "start") next = result.gone ? { startToken: null } : {};
        else next = result.gone ? { startedAt: null, activityToken: null, sentState: null } : {};
      }
    } else if (plan.push) {
      // APNs not configured: record observed counts only without pretending a start or update was sent.
      next = { frontSeen: plan.next.frontSeen ?? null, waitingSeen: plan.next.waitingSeen ?? 0 };
    }
    if (!Object.keys(next).length) continue;
    await db
      .update(liveActivityInstallations)
      .set({ ...next, updatedAt: new Date(now) })
      .where(eq(liveActivityInstallations.installation, row.installation));
  }
}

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
