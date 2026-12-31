import { larkApps, larkAttempts } from "@sigo/accounts/schema";
import { pruneDesktopSignInRequests, pruneLarkAttempts } from "@sigo/accounts/server";
import { sweepAccountPushReceipts, sweepLiveActivities } from "@sigo/notifications/gateway";
import { workspaceLarkApps } from "@sigo/workspaces/schema";
import { purgeExpiredWorkspaces } from "@sigo/workspaces/server";
import { and, isNotNull, notInArray } from "drizzle-orm";

import type { ApiEnv } from "./api.ts";
import { openDatabase } from "./database.ts";
import { sweepExplainerDepartures } from "./explainer-departures.ts";
import { sweepExplainerReports } from "./explainer-report-store.ts";
import { sweepVerification } from "./lark-verification.ts";
import { readApns } from "./live-activity.ts";
import { recoverMembershipAlerts } from "./workspace-store-membership-alerts.ts";
import { createWorkspaceStorePort } from "./workspace-store.ts";

async function logFailure(job: string, run: Promise<void>): Promise<void> {
  try {
    await run;
  } catch (error) {
    console.error(`${job} failed`, error);
    throw error;
  }
}

/**
 * Periodic sweep: zeroed Live Activities ending after 30 minutes, 8-hour expirations, and stale reports do not generate
 * requests on their own, and Workspaces past their 7-day restore window are purged for good (ADR-0045).
 */
export async function sweepApi(env: ApiEnv, scheduledTime = Date.now()): Promise<void> {
  const db = openDatabase(env.DB);
  // Each job runs to completion even when the other fails; failures are logged per job and fail the cron run together.
  const results = await Promise.allSettled([
    logFailure("Membership alerts", recoverMembershipAlerts(db, env, scheduledTime)),
    logFailure("Lark setup sweep", pruneLarkAttempts(db)),
    logFailure("Lark verification", sweepVerification(env, scheduledTime)),
    logFailure("Desktop sign-in sweep", pruneDesktopSignInRequests(db)),
    logFailure(
      "Account push receipts",
      sweepAccountPushReceipts({
        db,
        expoAccessToken: env.EXPO_ACCESS_TOKEN,
        now: () => scheduledTime,
      }),
    ),
    logFailure("Live Activity sweep", sweepLiveActivities({ db, apns: readApns(env) })),
    logFailure("Explainer departure sweep", sweepExplainerDepartures(env.DB, env.EXPLAINER_STORE)),
    logFailure(
      "Explainer moderation sweep",
      sweepExplainerReports(env.DB, env.EXPLAINER_STORE, env.EXPLAINER_CONTENT),
    ),
    logFailure(
      "Workspace purge",
      purgeExpiredWorkspaces(
        db,
        Date.now(),
        createWorkspaceStorePort(env.WORKSPACE_STORE, env.WORKSPACE_GRANTS),
      ),
    ),
  ]);
  // Purging a Workspace cascades to its binding. Retire the orphaned credentials
  // and any exchanges still holding copies in the same sweep.
  const connected = db.select({ id: workspaceLarkApps.connectionId }).from(workspaceLarkApps);
  await db.batch([
    db
      .delete(larkAttempts)
      .where(
        and(isNotNull(larkAttempts.connection), notInArray(larkAttempts.connection, connected)),
      ),
    db.delete(larkApps).where(notInArray(larkApps.id, connected)),
  ]);
  const failures = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  if (failures.length > 0) throw new AggregateError(failures, "API sweep failed");
}
