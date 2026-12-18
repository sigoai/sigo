import type { BotActionTarget } from "@sigo/bots/headless";

import { relayConnectionFor } from "../environment/relay.ts";
import {
  fetchMobileDecryptedArchivePage,
  fetchMobileDecryptedPresence,
  fetchMobileDecryptedReadSnapshot,
  syncMobileSnapshotKey,
} from "./cloud-snapshots.ts";

export function mobileBotTarget(service: URL, environmentId: string): BotActionTarget {
  const connection = relayConnectionFor(service, environmentId);
  return {
    environmentKey: connection.id,
    environmentId,
    rpc: connection.rpc,
    snapshots: {
      readPresence: () => fetchMobileDecryptedPresence(service, environmentId),
      readConversation: (botId) => fetchMobileDecryptedReadSnapshot(service, environmentId, botId),
      readArchivePage: (botId, pageId) =>
        fetchMobileDecryptedArchivePage(service, environmentId, botId, pageId),
    },
    syncSnapshotKey: async () =>
      connection.access && syncMobileSnapshotKey(connection.access, connection.rpc),
    mutationSignal: (timeout) => AbortSignal.timeout(timeout),
  };
}
