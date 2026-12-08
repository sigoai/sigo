import type { ProjectedTerminal } from "@sigo/environment/contract";
import { useSyncExternalStore } from "react";

import type { EnvironmentClient } from "./environment-api.ts";
import {
  computeSpaceTabLabels,
  EMPTY_TAB_LABELS,
  terminalStoreKey,
  type SpaceTabDescriptor,
} from "./environment-projection-index.ts";
import {
  getCachedEnvironmentProjection,
  peekTerminalProjectionSlice,
  subscribeTerminalProjectionKeys,
} from "./environment-projection.ts";

export type { SpaceTabDescriptor };

/** Pure read-only single-terminal snapshot getter for synchronous frame-0 render reads. */
export function readEnvironmentTerminal(
  client: EnvironmentClient | undefined,
  coreId: string | undefined,
  address: string | undefined,
): ProjectedTerminal | undefined {
  if (!client || !coreId || !address) return undefined;
  return peekTerminalProjectionSlice(client)?.readTerminal(coreId, address);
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
  return fallbackTerminals?.find((entry) => entry.address === address);
}

/**
 * Fine-grained synchronous single-terminal subscription keyed by `(environmentId, coreId, address)`.
 * Reads synchronously from the shared projection store on frame 0 so mounting panes never flash an empty state.
 */
export function useEnvironmentTerminal(
  client: EnvironmentClient | undefined,
  coreId: string | undefined,
  address: string | undefined,
  enabled = true,
): ProjectedTerminal | undefined {
  const active = Boolean(client && coreId && address) && enabled;
  return useSyncExternalStore(
    (listener) =>
      active && client && coreId && address
        ? subscribeTerminalProjectionKeys(client, [terminalStoreKey(coreId, address)], listener)
        : () => undefined,
    () => (active ? readEnvironmentTerminal(client, coreId, address) : undefined),
    () => undefined,
  );
}

const coldTabLabelSnapshots = new Map<string, readonly string[]>();
const MAX_COLD_TAB_LABEL_SNAPSHOTS = 32;

function readColdTabLabels(
  coreId: string | undefined,
  tabs: readonly SpaceTabDescriptor[],
  zoomedTabId: string | undefined,
): readonly string[] {
  if (!coreId || tabs.length === 0) return EMPTY_TAB_LABELS;
  const cacheKey = `${coreId}\0${zoomedTabId ?? ""}\0${tabs.map((tab) => tab.id).join("\x1f")}`;
  const previous = coldTabLabelSnapshots.get(cacheKey);
  const next = computeSpaceTabLabels(undefined, coreId, tabs, zoomedTabId, previous);
  if (next !== previous) {
    if (coldTabLabelSnapshots.size >= MAX_COLD_TAB_LABEL_SNAPSHOTS) {
      coldTabLabelSnapshots.clear();
    }
    coldTabLabelSnapshots.set(cacheKey, next);
  }
  return next;
}

/**
 * Computes display labels for a Project's tabs while subscribing only to the terminal addresses referenced by those tabs.
 * Maintains a structurally-shared `readonly string[]` snapshot compared element-by-element so callers re-render only when at least one label changes.
 */
export function useEnvironmentTabLabels(
  client: EnvironmentClient | undefined,
  coreId: string | undefined,
  tabs: readonly SpaceTabDescriptor[],
  zoomedTabId: string | undefined,
): readonly string[] {
  const keys: string[] = [];
  if (client && coreId && tabs.length > 0) {
    const seen = new Set<string>();
    for (const tab of tabs) {
      for (const address of tab.panes) {
        if (!address) continue;
        const key = terminalStoreKey(coreId, address);
        if (!seen.has(key)) {
          seen.add(key);
          keys.push(key);
        }
      }
    }
  }
  return useSyncExternalStore(
    (listener) =>
      client && keys.length > 0
        ? subscribeTerminalProjectionKeys(client, keys, listener)
        : () => undefined,
    () => {
      if (!coreId || tabs.length === 0) return EMPTY_TAB_LABELS;
      const slice = client ? peekTerminalProjectionSlice(client) : undefined;
      if (!slice) return readColdTabLabels(coreId, tabs, zoomedTabId);
      return slice.readTabLabels(coreId, tabs, zoomedTabId);
    },
    () => EMPTY_TAB_LABELS,
  );
}
