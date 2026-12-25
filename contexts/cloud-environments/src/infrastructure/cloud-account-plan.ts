import { eq, sql } from "drizzle-orm";

import {
  CLOUD_QUOTA_WARNING_RATIO,
  cloudPlanTierSchema,
  DEFAULT_PLAN_LIMITS_SECONDS,
  type CloudPlanTier,
} from "../contract.ts";
import type { CloudEnvironmentsDatabase } from "./cloud-database.ts";
import { bucketId, currentDayKey } from "./cloud-time.ts";
import { cloudAccountPlans, cloudRuntimeBuckets } from "./schema.ts";

export interface AccountPlanRecord {
  accountId: string;
  plan: CloudPlanTier;
  dailyLimitSeconds: number;
}

/** The plan of an account. An account without a record is on Free (0s/day cloud computer time per ADR-0046). */
export async function readAccountPlan(
  db: CloudEnvironmentsDatabase,
  accountId: string,
): Promise<AccountPlanRecord> {
  const [record] = await db
    .select()
    .from(cloudAccountPlans)
    .where(eq(cloudAccountPlans.accountId, accountId))
    .limit(1);
  if (!record)
    return { accountId, plan: "free", dailyLimitSeconds: DEFAULT_PLAN_LIMITS_SECONDS.free };
  return {
    accountId,
    plan: cloudPlanTierSchema.parse(record.plan),
    dailyLimitSeconds: record.dailyLimitSeconds,
  };
}

export async function setAccountPlan(
  db: CloudEnvironmentsDatabase,
  input: {
    accountId: string;
    plan: CloudPlanTier;
    dailyLimitSeconds?: number;
  },
  nowMs: number = Date.now(),
): Promise<AccountPlanRecord> {
  const limitSeconds = Math.max(
    0,
    input.dailyLimitSeconds ?? DEFAULT_PLAN_LIMITS_SECONDS[input.plan],
  );
  const nowDate = new Date(nowMs);
  const day = currentDayKey(nowMs);
  const id = bucketId(input.accountId, day);
  // Clear stale alert timestamps when a same-day plan change puts today's usage below threshold.
  const warningNotifiedAt =
    limitSeconds <= 0
      ? null
      : sql<Date | null>`CASE WHEN CAST(${cloudRuntimeBuckets.usedSeconds} AS REAL) / ${limitSeconds} < ${CLOUD_QUOTA_WARNING_RATIO} THEN NULL ELSE ${cloudRuntimeBuckets.warningNotifiedAt} END`;
  const exhaustedAt =
    limitSeconds <= 0
      ? cloudRuntimeBuckets.exhaustedAt
      : sql<Date | null>`CASE WHEN ${cloudRuntimeBuckets.usedSeconds} < ${limitSeconds} THEN NULL ELSE ${cloudRuntimeBuckets.exhaustedAt} END`;

  await db.batch([
    db
      .insert(cloudAccountPlans)
      .values({
        accountId: input.accountId,
        plan: input.plan,
        dailyLimitSeconds: limitSeconds,
        updatedAt: nowDate,
      })
      .onConflictDoUpdate({
        target: cloudAccountPlans.accountId,
        set: {
          plan: input.plan,
          dailyLimitSeconds: limitSeconds,
          updatedAt: nowDate,
        },
      }),
    db
      .insert(cloudRuntimeBuckets)
      .values({
        id,
        accountId: input.accountId,
        day,
        plan: input.plan,
        limitSeconds,
        usedSeconds: 0,
        warningNotifiedAt: null,
        exhaustedAt: null,
        updatedAt: nowDate,
      })
      .onConflictDoUpdate({
        target: cloudRuntimeBuckets.id,
        set: {
          plan: input.plan,
          limitSeconds,
          warningNotifiedAt,
          exhaustedAt,
          updatedAt: nowDate,
        },
      }),
  ]);

  return {
    accountId: input.accountId,
    plan: input.plan,
    dailyLimitSeconds: limitSeconds,
  };
}
