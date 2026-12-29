import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { useQuery } from "@tanstack/react-query";

import { findCuratedModel, type ModelAccessOverviewResponse } from "../contract.ts";
import { modelAccessOverviewQueryOptions } from "./queries.ts";

/**
 * Whether the model of a Bot sees images, as its computer decides it for a turn (ADR-0124). `undefined` while a client
 * cannot tell, and then nothing is said.
 */
export function botSeesImages(
  overview: Pick<ModelAccessOverviewResponse, "botModel" | "credentials"> | undefined,
): boolean | undefined {
  const brain = overview?.botModel?.brain;
  if (brain?.mode !== "byok_api") return undefined;
  const credential = overview?.credentials.find(({ id }) => id === brain.credentialId);
  if (!credential) return undefined;
  // A model that is not listed does not see them.
  return findCuratedModel(credential.provider, brain.modelId)?.seesImages ?? false;
}

/** `enabled`: something of the page depends on the answer, and the computer is online. */
export function useBotSeesImages(
  key: string,
  rpc: DaemonRpcClient,
  botId: string,
  enabled: boolean,
): boolean | undefined {
  const { data } = useQuery(modelAccessOverviewQueryOptions(key, rpc, botId, enabled));
  return botSeesImages(data);
}
