import type { ProjectedTerminal } from "@sigo/environment/contract";
import {
  useEnvironmentProjection as useProjection,
  useEnvironmentTerminal,
} from "@sigo/environment/headless";
import { useShallow } from "@sigo/state/react";
import { useEffect } from "react";

import type { EnvironmentConnection } from "./connection.ts";
import {
  getEnvironmentProjectionStore,
  toMobileProjection,
  type MobileEnvironmentProjectionState,
} from "./environment-projection-store.ts";

export {
  resetEnvironmentProjectionStores,
  type MobileEnvironmentProjectionState,
} from "./environment-projection-store.ts";

export function useEnvironmentProjection(
  connection: EnvironmentConnection,
  active: boolean,
  networkEpoch = 0,
  reference?: { coreId: string; terminalId: string },
  loadOffline = false,
): {
  state: MobileEnvironmentProjectionState;
  terminal: ProjectedTerminal | undefined;
  retry: () => void;
  reconnectNow: () => void;
} {
  const store = getEnvironmentProjectionStore(connection);
  const state = useProjection(store, {
    active,
    topology: reference !== undefined,
    selector: useShallow(toMobileProjection),
  });
  const terminal = useEnvironmentTerminal(store, reference?.coreId, reference?.terminalId, active);

  useEffect(() => {
    if (active && networkEpoch !== 0) store.reconnect();
  }, [store, active, networkEpoch]);

  useEffect(() => {
    if (!loadOffline) return;
    const controller = new AbortController();
    store.loadOfflineSnapshot(controller.signal);
    return () => controller.abort();
  }, [store, loadOffline]);

  return {
    state,
    terminal,
    retry: () => store.retry(),
    reconnectNow: () => store.reconnect(),
  };
}

/** Whether a terminal still exists on this computer. Without an open connection nothing is known to exist. */
export function useHasTerminal(
  connection: EnvironmentConnection,
  active: boolean,
): (terminal: { readonly coreId: string; readonly terminalId: string }) => boolean {
  const directory = useProjection(getEnvironmentProjectionStore(connection), {
    active,
    topology: true,
    selector: (state: Parameters<typeof toMobileProjection>[0]) =>
      toMobileProjection(state).projection?.directory,
  });
  return ({ coreId, terminalId }) =>
    active &&
    Boolean(
      directory?.cores
        .find((core) => core.coreId === coreId)
        ?.terminals.some((terminal) => terminal.terminalId === terminalId),
    );
}
