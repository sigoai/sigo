import { useStore } from "@sigo/state/react";

import { useWorkbenchStores } from "./workbench-stores.tsx";

const disabledClock = {
  subscribe: () => () => undefined,
  getState: () => ({ now: 0 }),
  getInitialState: () => ({ now: 0 }),
};

/** One second clock shared by the active time labels in a Workbench. */
export function useNow(enabled = true): number {
  const { clockStore } = useWorkbenchStores();
  return useStore(enabled ? clockStore : disabledClock, ({ now }) => now);
}
