import { forgetCloudAccount } from "@sigo/cloud-environments/server";
import { forgetAccountPushTokens, forgetLiveActivityAccount } from "@sigo/notifications/gateway";
import { unlinkAccountEnvironments } from "@sigo/relay/server";
import { purgeAccountWorkspaces } from "@sigo/workspaces/server";

import type { ApiEnv } from "./api.ts";
import type { Database } from "./database.ts";
import type { RelayControlPort } from "./relay-control.ts";
import { createWorkspaceStorePort } from "./workspace-store.ts";

/** Delete the Account's Cloud rows, R2 objects (backups, snapshots, staged migrations), Live Activities, and account push tokens. */
async function forgetAccountServiceState(db: Database, storage: R2Bucket, accountId: string) {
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

export async function purgeAccountData(
  db: Database,
  env: Pick<ApiEnv, "EXPLAINER_STORE" | "CLOUD_STORAGE" | "WORKSPACE_STORE" | "WORKSPACE_GRANTS">,
  relay: RelayControlPort,
  accountId: string,
): Promise<void> {
  await env.EXPLAINER_STORE.getByName(accountId).purge();
  await forgetAccountServiceState(db, env.CLOUD_STORAGE, accountId);
  await unlinkAccountEnvironments(db, accountId, {
    fenceLink: (id, generation) => relay.fenceLink(id, generation),
    disconnectLink: (id, generation) => relay.disconnectLink(id, generation),
  });
  await purgeAccountWorkspaces(
    db,
    accountId,
    createWorkspaceStorePort(env.WORKSPACE_STORE, env.WORKSPACE_GRANTS),
  );
}
