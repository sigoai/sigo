import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { useQuery } from "@tanstack/react-query";

import { modelAccessOverviewQueryOptions } from "./queries.ts";

/**
 * Whether the model of a Bot sees images, as its computer decides it for a turn (ADR-0124). `undefined` while the
 * computer has not said it, and then nothing is said. `enabled`: something of the page depends on the answer, and the
 * computer is online.
 */
export function useBotSeesImages(
  key: string,
  rpc: DaemonRpcClient,
  botId: string,
  enabled: boolean,
): boolean | undefined {
  return useQuery(modelAccessOverviewQueryOptions(key, rpc, botId, enabled)).data?.botSeesImages;
}
