import { environmentLinks } from "@sigo/relay/schema";
import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";

import {
  LIVE_ACTIVITY_ATTRIBUTES_TYPE,
  liveActivityReportSchema,
  type LiveActivityState,
} from "../contract.ts";
import type { ApnsClient } from "./apns.ts";
import { parse } from "./expo.ts";
import type { PushGatewayDatabase } from "./handler.ts";
import {
  liveActivityInstallations,
  liveActivityReports,
  pushCredentialReports,
  pushCredentials,
} from "./schema.ts";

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

/** Active reports at this moment for each computer under the account (via EnvironmentLink), with where the computer comes from. */
function accountReports(
  db: PushGatewayDatabase,
  accountId: string,
  now: number,
): Promise<(ReportRow & { originKind: string | null })[]> {
  return db
    .select({
      source: liveActivityReports.environmentId,
      originKind: environmentLinks.originKind,
      ...reportColumns,
    })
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
  const reports = await accountReports(options.db, accountId, now);
  // A release build of the app counts what it shows: no development Environments (ADR-0100).
  const release = summarize(reports.filter(({ originKind }) => originKind !== "development"));
  const all = summarize(reports);
  await pushPlans(
    rows.map((row) => ({ row, summary: row.development ? all : release })),
    options,
    now,
  );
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
  const summary = summarize(reports);
  await pushPlans(
    rows.map((row) => ({ row, summary })),
    options,
    now,
  );
}

async function pushPlans(
  installations: { row: InstallationRow; summary: Summary }[],
  options: LiveActivityGatewayOptions,
  now: number,
) {
  const { db, apns } = options;
  for (const { row, summary } of installations) {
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
