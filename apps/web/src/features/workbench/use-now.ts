import { useStore } from "@sigo/state/react";

import { useWorkbenchStores, type ClockPrecision } from "./workbench-stores.tsx";

const disabledClock = {
  subscribe: () => () => undefined,
  getState: () => ({ now: 0 }),
  getInitialState: () => ({ now: 0 }),
};

/**
 * Shared Workbench clock for time labels. Minute precision (default) wakes only at minute
 * boundaries; pass `"second"` only from sub-minute countdown controls, which keep one-second ticks
 * while mounted.
 */
export function useNow(enabled = true, precision: ClockPrecision = "minute"): number {
  const { clockStore } = useWorkbenchStores();
  const clock = precision === "second" ? clockStore.seconds : clockStore;
  return useStore(enabled ? clock : disabledClock, ({ now }) => now);
}
