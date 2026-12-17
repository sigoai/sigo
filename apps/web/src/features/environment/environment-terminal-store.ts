import { terminalStoreKey, type SpaceTabDescriptor } from "@sigo/environment/client";
import type { ProjectedTerminal } from "@sigo/environment/contract";
import {
  useEnvironmentTabLabels as useTabLabels,
  useEnvironmentTerminal as useTerminal,
} from "@sigo/environment/headless";

import type { EnvironmentClient } from "./environment-api.ts";
import {
  getCachedEnvironmentProjection,
  getEnvironmentProjectionStore,
  peekEnvironmentProjectionStore,
} from "./environment-projection.ts";

export type { SpaceTabDescriptor };

/** Pure read-only single-terminal snapshot getter for synchronous frame-0 render reads. */
export function readEnvironmentTerminal(
  client: EnvironmentClient | undefined,
  coreId: string | undefined,
  address: string | undefined,
): ProjectedTerminal | undefined {
  if (!client || !coreId || !address) return undefined;
  return peekEnvironmentProjectionStore(client)?.terminals.get(terminalStoreKey(coreId, address));
}

/**
 * Resolves a terminal entry preferring the live keyed projection store when initialized,
 * falling back to the directory query snapshot before the projection stream connects.
 */
export function resolveProjectedTerminal(
  client: EnvironmentClient | undefined,
  liveTerminal: ProjectedTerminal | undefined,
  fallbackTerminals: readonly ProjectedTerminal[] | undefined,
  address: string | undefined,
): ProjectedTerminal | undefined {
  if (!address) return undefined;
  if (client && getCachedEnvironmentProjection(client) !== undefined) {
    return liveTerminal;
  }
  return fallbackTerminals?.find((entry) => entry.terminalId === address);
}

export function useEnvironmentTerminal(
  client: EnvironmentClient | undefined,
  coreId: string | undefined,
  address: string | undefined,
  enabled = true,
): ProjectedTerminal | undefined {
  return useTerminal(
    client && enabled ? getEnvironmentProjectionStore(client) : undefined,
    coreId,
    address,
    enabled,
  );
}

export function useEnvironmentTabLabels(
  client: EnvironmentClient | undefined,
  coreId: string | undefined,
  tabs: readonly SpaceTabDescriptor[],
  zoomedTabId: string | undefined,
): readonly string[] {
  return useTabLabels(
    client ? getEnvironmentProjectionStore(client) : undefined,
    coreId,
    tabs,
    zoomedTabId,
  );
}
