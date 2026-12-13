import { eq } from "drizzle-orm";

import {
  cloudEnvironmentStateSchema,
  type CloudEnvironmentState,
  type CloudEnvironmentSummary,
} from "../contract.ts";
import type { CloudEnvironmentsDatabase } from "./cloud-database.ts";
import { cloudEnvironments } from "./schema.ts";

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
