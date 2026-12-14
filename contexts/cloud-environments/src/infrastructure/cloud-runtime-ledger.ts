import { and, eq, sql } from "drizzle-orm";

import {
  CLOUD_QUOTA_WARNING_RATIO,
  type CloudEnvironmentSummary,
  type CloudUsageSummary,
} from "../contract.ts";
import { getOrInitAccountPlan, type AccountPlanRecord } from "./cloud-account-plan.ts";
import type { CloudEnvironmentsDatabase } from "./cloud-database.ts";
import { listAccountCloudEnvironments } from "./cloud-environment-records.ts";
import { bucketId, currentDayKey, nextDayResetIso } from "./cloud-time.ts";
import { cloudRuntimeBuckets, cloudRuntimeLedger } from "./schema.ts";

export type { CloudEnvironmentsDatabase } from "./cloud-database.ts";
export {
  getOrInitAccountPlan,
  setAccountPlan,
  type AccountPlanRecord,
} from "./cloud-account-plan.ts";
export {
  findCloudEnvironment,
  listAccountCloudEnvironments,
  provisionCloudEnvironment,
  updateCloudEnvironmentMirror,
} from "./cloud-environment-records.ts";
export { currentDayKey, nextDayResetIso } from "./cloud-time.ts";
export { forgetCloudAccount } from "./cloud-account-deletion.ts";

function computeUsageSummary(input: {
  accountId: string;
  day: string;
  plan: AccountPlanRecord;
  usedSeconds: number;
  limitSeconds: number;
  nowMs: number;
  environments: CloudEnvironmentSummary[];
}): CloudUsageSummary {
  const limitSeconds = Math.max(0, input.limitSeconds);
  const usedSeconds = Math.max(0, input.usedSeconds);
  const remainingSeconds = Math.max(0, limitSeconds - usedSeconds);
  const usageRatio = limitSeconds > 0 ? usedSeconds / limitSeconds : 1;
  const exhausted = limitSeconds <= 0 || usedSeconds >= limitSeconds;
  const warning80 = limitSeconds > 0 && (exhausted || usageRatio >= CLOUD_QUOTA_WARNING_RATIO);

  return {
    accountId: input.accountId,
    day: input.day,
    plan: input.plan.plan,
    limitSeconds,
    usedSeconds,
    remainingSeconds,
    usageRatio,
    warning80,
    exhausted,
    resetsAt: nextDayResetIso(input.nowMs),
    environments: input.environments,
  };
}

/** Fetches the account's current daily cloud runtime usage summary and Cloud environment list. */
export async function getCloudUsage(
  db: CloudEnvironmentsDatabase,
  accountId: string,
  nowMs: number = Date.now(),
): Promise<CloudUsageSummary> {
  const plan = await getOrInitAccountPlan(db, accountId, nowMs);
  const day = currentDayKey(nowMs);
  const id = bucketId(accountId, day);

  const [bucketRows, environments] = await Promise.all([
    db.select().from(cloudRuntimeBuckets).where(eq(cloudRuntimeBuckets.id, id)).limit(1),
    listAccountCloudEnvironments(db, accountId),
  ]);
  const bucket = bucketRows[0];
  return computeUsageSummary({
    accountId,
    day,
    plan,
    usedSeconds: bucket?.usedSeconds ?? 0,
    limitSeconds: bucket?.limitSeconds ?? plan.dailyLimitSeconds,
    nowMs,
    environments,
  });
}

export interface RecordRuntimeUsageResult {
  applied: boolean;
  usage: CloudUsageSummary;
  justReachedWarning80: boolean;
  justExhausted: boolean;
}

/**
 * Idempotently meters active container runtime seconds into `cloud_runtime_ledger` and
 * updates the account's daily `cloud_runtime_buckets` total. Replaying the same
 * `settlementId` never double-charges the bucket.
 */
export async function recordRuntimeUsage(
  db: CloudEnvironmentsDatabase,
  input: {
    settlementId: string;
    accountId: string;
    environmentId: string;
    seconds: number;
    nowMs?: number;
  },
): Promise<RecordRuntimeUsageResult> {
  const nowMs = input.nowMs ?? Date.now();
  const safeSeconds = Math.max(0, Math.floor(input.seconds));
  const plan = await getOrInitAccountPlan(db, input.accountId, nowMs);
  const day = currentDayKey(nowMs);
  const id = bucketId(input.accountId, day);
  const nowDate = new Date(nowMs);

  // Ensure the daily bucket exists before updating.
  await db
    .insert(cloudRuntimeBuckets)
    .values({
      id,
      accountId: input.accountId,
      day,
      plan: plan.plan,
      limitSeconds: plan.dailyLimitSeconds,
      usedSeconds: 0,
      warningNotifiedAt: null,
      exhaustedAt: null,
      updatedAt: nowDate,
    })
    .onConflictDoNothing({ target: cloudRuntimeBuckets.id });

  if (safeSeconds === 0) {
    const usage = await getCloudUsage(db, input.accountId, nowMs);
    return { applied: false, usage, justReachedWarning80: false, justExhausted: false };
  }

  const inserted = await db
    .insert(cloudRuntimeLedger)
    .values({
      settlementId: input.settlementId,
      accountId: input.accountId,
      environmentId: input.environmentId,
      day,
      seconds: safeSeconds,
      recordedAt: nowDate,
    })
    .onConflictDoNothing({ target: cloudRuntimeLedger.settlementId })
    .returning({ settlementId: cloudRuntimeLedger.settlementId });

  const applied = inserted.length > 0;
  if (!applied) {
    const usage = await getCloudUsage(db, input.accountId, nowMs);
    return { applied: false, usage, justReachedWarning80: false, justExhausted: false };
  }

  const [beforeBucket] = await db
    .select()
    .from(cloudRuntimeBuckets)
    .where(eq(cloudRuntimeBuckets.id, id))
    .limit(1);

  await db
    .update(cloudRuntimeBuckets)
    .set({
      usedSeconds: sql`${cloudRuntimeBuckets.usedSeconds} + ${safeSeconds}`,
      updatedAt: nowDate,
    })
    .where(and(eq(cloudRuntimeBuckets.id, id), eq(cloudRuntimeBuckets.accountId, input.accountId)));

  const usage = await getCloudUsage(db, input.accountId, nowMs);
  const justReachedWarning80 = usage.warning80 && !beforeBucket?.warningNotifiedAt;
  const justExhausted = usage.exhausted && !beforeBucket?.exhaustedAt;

  if (justReachedWarning80 || justExhausted) {
    await db
      .update(cloudRuntimeBuckets)
      .set({
        ...(justReachedWarning80 && { warningNotifiedAt: nowDate }),
        ...(justExhausted && { exhaustedAt: nowDate }),
        updatedAt: nowDate,
      })
      .where(eq(cloudRuntimeBuckets.id, id));
  }

  return { applied: true, usage, justReachedWarning80, justExhausted };
}
