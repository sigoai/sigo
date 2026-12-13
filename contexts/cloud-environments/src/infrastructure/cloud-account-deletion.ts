import { and, eq, inArray, ne } from "drizzle-orm";

import type { CloudEnvironmentsDatabase } from "./cloud-database.ts";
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
