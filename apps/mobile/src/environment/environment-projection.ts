import { useEffect, useSyncExternalStore } from "react";

import type { EnvironmentConnection } from "./connection.ts";
import {
  getEnvironmentProjectionStore,
  type MobileEnvironmentProjectionState,
} from "./environment-projection-store.ts";

export {
  APPROVAL_POLL_MS,
  getEnvironmentProjectionStore,
  MobileEnvironmentProjectionStore,
  resetEnvironmentProjectionStores,
  type EnvironmentProjectionStoreOptions,
  type MobileEnvironmentPhase,
  type MobileEnvironmentProjectionState,
} from "./environment-projection-store.ts";

/**
 * Subscribe to the unified environment projection stream for a computer:
 * - When `active` is false (backgrounded or screen not visible), releases retention and aborts the stream when no other consumers remain to save battery;
 * - When `networkEpoch` increments (network recovery), immediately wakes backoff retry to sync the latest snapshot.
 */
export function useEnvironmentProjection(
  connection: EnvironmentConnection,
  active: boolean,
  networkEpoch = 0,
): {
  state: MobileEnvironmentProjectionState;
  retry: () => void;
  reconnectNow: () => void;
} {
  const store = getEnvironmentProjectionStore(connection);
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);

  useEffect(() => {
    if (!active) return;
    return store.retain();
  }, [store, active]);

  useEffect(() => {
    if (!active || networkEpoch === 0) return;
    store.reconnectNow();
  }, [store, active, networkEpoch]);

  return {
    state,
    retry: () => store.retry(),
    reconnectNow: () => store.reconnectNow(),
  };
}
