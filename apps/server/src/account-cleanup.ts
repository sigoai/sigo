import { forgetCloudAccount } from "@sigo/cloud-environments/server";
import { forgetAccountPushTokens, forgetLiveActivityAccount } from "@sigo/notifications/gateway";

import type { Database } from "./database.ts";

/** Delete the Account's Cloud rows, R2 objects (backups, snapshots, staged migrations), Live Activities, and account push tokens. */
export async function forgetAccountServiceState(
  db: Database,
  storage: R2Bucket,
  accountId: string,
) {
  await forgetCloudAccount(db, accountId, async (keys) => {
    for (let start = 0; start < keys.length; start += 1000) {
      await storage.delete(keys.slice(start, start + 1000));
    }

    const prefix = `migrations/${accountId}/`;
    let cursor: string | undefined;
    do {
      const page = await storage.list({ prefix, ...(cursor && { cursor }) });
      if (page.objects.length) await storage.delete(page.objects.map(({ key }) => key));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  });
  await Promise.all([
    forgetLiveActivityAccount(db, accountId),
    forgetAccountPushTokens(db, accountId),
  ]);
}
