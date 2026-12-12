import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import {
  CLOUD_QUOTA_WARNING_RATIO,
  cloudEnvironmentStateSchema,
  cloudPlanTierSchema,
  DEFAULT_PLAN_LIMITS_SECONDS,
  type CloudEnvironmentState,
  type CloudEnvironmentSummary,
  type CloudPlanTier,
  type CloudUsageSummary,
} from "../contract.ts";
import {
  accountBotPresenceSnapshots,
  accountBotReadSnapshots,
  botPresenceSnapshots,
  botReadSnapshots,
  cloudAccountDeletionObjects,
  cloudAccountPlans,
  cloudEnvironments,
  cloudRuntimeBuckets,
  cloudRuntimeLedger,
  webhookRoutes,
} from "./schema.ts";

export type CloudEnvironmentsDatabase = DrizzleD1Database<Record<string, unknown>>;

export function currentDayKey(nowMs: number = Date.now()): string {
  const date = new Date(nowMs);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function nextDayResetIso(nowMs: number = Date.now()): string {
  const date = new Date(nowMs);
  const next = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1, 0, 0, 0, 0),
  );
  return next.toISOString();
}

function bucketId(accountId: string, day: string): string {
  return `${accountId}:${day}`;
}

export interface AccountPlanRecord {
  accountId: string;
  plan: CloudPlanTier;
  dailyLimitSeconds: number;
}

/**
 * Ensures an account has a plan record. New accounts default to the `free` tier (0s/day cloud
 * computer time per ADR-0046) unless explicitly configured.
 */
export async function getOrInitAccountPlan(
  db: CloudEnvironmentsDatabase,
  accountId: string,
  nowMs: number = Date.now(),
): Promise<AccountPlanRecord> {
  const [existing] = await db
    .select()
    .from(cloudAccountPlans)
    .where(eq(cloudAccountPlans.accountId, accountId))
    .limit(1);
  if (existing) {
    return {
      accountId: existing.accountId,
      plan: cloudPlanTierSchema.parse(existing.plan),
      dailyLimitSeconds: existing.dailyLimitSeconds,
    };
  }
  const defaultLimit = DEFAULT_PLAN_LIMITS_SECONDS.free;
  await db
    .insert(cloudAccountPlans)
    .values({
      accountId,
      plan: "free",
      dailyLimitSeconds: defaultLimit,
      updatedAt: new Date(nowMs),
    })
    .onConflictDoNothing({ target: cloudAccountPlans.accountId });
  return {
    accountId,
    plan: "free",
    dailyLimitSeconds: defaultLimit,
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

export async function listAccountCloudEnvironments(
  db: CloudEnvironmentsDatabase,
  accountId: string,
): Promise<CloudEnvironmentSummary[]> {
  const rows = await db
    .select()
    .from(cloudEnvironments)
    .where(eq(cloudEnvironments.accountId, accountId));
  return rows.map((row) => ({
    environmentId: row.environmentId,
    name: row.name,
    state: cloudEnvironmentStateSchema.parse(row.state),
    activeBackupKey: row.activeBackupKey,
    updatedAt: row.updatedAt.getTime(),
  }));
}

export async function provisionCloudEnvironment(
  db: CloudEnvironmentsDatabase,
  input: {
    environmentId: string;
    accountId: string;
    name: string;
  },
  nowMs: number = Date.now(),
): Promise<{ status: "created" | "exists" | "taken" }> {
  const nowDate = new Date(nowMs);
  await db
    .insert(cloudEnvironments)
    .values({
      environmentId: input.environmentId,
      accountId: input.accountId,
      name: input.name,
      state: "hibernated",
      activeBackupKey: null,
      createdAt: nowDate,
      updatedAt: nowDate,
    })
    .onConflictDoNothing({ target: cloudEnvironments.environmentId });

  const [row] = await db
    .select()
    .from(cloudEnvironments)
    .where(eq(cloudEnvironments.environmentId, input.environmentId))
    .limit(1);
  if (!row || row.accountId !== input.accountId) return { status: "taken" };
  return { status: row.createdAt.getTime() === nowMs ? "created" : "exists" };
}

export async function findCloudEnvironment(
  db: CloudEnvironmentsDatabase,
  environmentId: string,
): Promise<
  | {
      environmentId: string;
      accountId: string;
      name: string;
      state: CloudEnvironmentState;
      activeBackupKey: string | null;
      updatedAt: number;
    }
  | undefined
> {
  const [row] = await db
    .select()
    .from(cloudEnvironments)
    .where(eq(cloudEnvironments.environmentId, environmentId))
    .limit(1);
  if (!row) return;
  return {
    environmentId: row.environmentId,
    accountId: row.accountId,
    name: row.name,
    state: cloudEnvironmentStateSchema.parse(row.state),
    activeBackupKey: row.activeBackupKey,
    updatedAt: row.updatedAt.getTime(),
  };
}

export async function updateCloudEnvironmentMirror(
  db: CloudEnvironmentsDatabase,
  input: {
    environmentId: string;
    state: CloudEnvironmentState;
    activeBackupKey: string | null;
  },
  nowMs: number = Date.now(),
): Promise<void> {
  await db
    .update(cloudEnvironments)
    .set({
      state: input.state,
      activeBackupKey: input.activeBackupKey,
      updatedAt: new Date(nowMs),
    })
    .where(eq(cloudEnvironments.environmentId, input.environmentId));
}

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

/** Persist the R2 deletion work in the same transaction that removes the Cloud rows. */
export async function forgetCloudAccount(
  db: CloudEnvironmentsDatabase,
  accountId: string,
  deleteObjects: (keys: string[]) => Promise<void>,
): Promise<void> {
  await db.batch([
    db
      .insert(cloudAccountDeletionObjects)
      .select(
        db
          .select({
            accountId: cloudEnvironments.accountId,
            objectKey: cloudEnvironments.activeBackupKey,
          })
          .from(cloudEnvironments)
          .where(
            and(
              eq(cloudEnvironments.accountId, accountId),
              ne(cloudEnvironments.activeBackupKey, ""),
            ),
          ),
      )
      .onConflictDoNothing(),
    db
      .insert(cloudAccountDeletionObjects)
      .select(
        db
          .select({ accountId: botReadSnapshots.accountId, objectKey: botReadSnapshots.r2Key })
          .from(botReadSnapshots)
          .where(eq(botReadSnapshots.accountId, accountId)),
      )
      .onConflictDoNothing(),
    db
      .insert(cloudAccountDeletionObjects)
      .select(
        db
          .select({
            accountId: accountBotReadSnapshots.accountId,
            objectKey: accountBotReadSnapshots.r2Key,
          })
          .from(accountBotReadSnapshots)
          .where(eq(accountBotReadSnapshots.accountId, accountId)),
      )
      .onConflictDoNothing(),
    db.delete(accountBotReadSnapshots).where(eq(accountBotReadSnapshots.accountId, accountId)),
    db
      .delete(accountBotPresenceSnapshots)
      .where(eq(accountBotPresenceSnapshots.accountId, accountId)),
    db.delete(botReadSnapshots).where(eq(botReadSnapshots.accountId, accountId)),
    db.delete(botPresenceSnapshots).where(eq(botPresenceSnapshots.accountId, accountId)),
    db.delete(webhookRoutes).where(eq(webhookRoutes.accountId, accountId)),
    db.delete(cloudRuntimeLedger).where(eq(cloudRuntimeLedger.accountId, accountId)),
    db.delete(cloudRuntimeBuckets).where(eq(cloudRuntimeBuckets.accountId, accountId)),
    db.delete(cloudAccountPlans).where(eq(cloudAccountPlans.accountId, accountId)),
    db.delete(cloudEnvironments).where(eq(cloudEnvironments.accountId, accountId)),
  ]);
  const owned = eq(cloudAccountDeletionObjects.accountId, accountId);
  const objects = await db
    .select({ key: cloudAccountDeletionObjects.objectKey })
    .from(cloudAccountDeletionObjects)
    .where(owned);
  const keys = objects.map(({ key }) => key);
  await deleteObjects(keys);

  // Clear only the keys handled by this attempt. D1 allows 100 bindings per statement.
  const keysPerStatement = 99;
  for (let start = 0; start < keys.length; start += keysPerStatement) {
    await db
      .delete(cloudAccountDeletionObjects)
      .where(
        and(
          owned,
          inArray(
            cloudAccountDeletionObjects.objectKey,
            keys.slice(start, start + keysPerStatement),
          ),
        ),
      );
  }
}
