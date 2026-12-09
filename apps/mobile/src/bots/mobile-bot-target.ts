import type { BotActionTarget } from "@sigo/bots/headless";

import { createMobileBotTransport } from "../environment-api.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import {
  fetchMobileDecryptedArchivePage,
  fetchMobileDecryptedPresence,
  fetchMobileDecryptedReadSnapshot,
  syncMobileSnapshotKey,
} from "./cloud-snapshots.ts";

export function mobileBotTarget(service: URL, environmentId: string): BotActionTarget {
  const connection = relayConnectionFor(service, environmentId);
  const transport = createMobileBotTransport(connection);
  return {
    environmentKey: connection.id,
    environmentId,
    transport,
    snapshots: {
      readPresence: () => fetchMobileDecryptedPresence(service, environmentId),
      readConversation: (botId) => fetchMobileDecryptedReadSnapshot(service, environmentId, botId),
      readArchivePage: (botId, pageId) =>
        fetchMobileDecryptedArchivePage(service, environmentId, botId, pageId),
    },
    syncSnapshotKey: async () =>
      connection.access && syncMobileSnapshotKey(connection.access, transport),
    mutationSignal: (timeout) => AbortSignal.timeout(timeout),
  };
}
