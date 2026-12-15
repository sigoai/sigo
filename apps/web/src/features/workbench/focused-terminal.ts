import { useStore } from "@sigo/state/react";

import { useWorkbenchStores, type WorkbenchStores } from "./workbench-stores.tsx";

export interface FocusedTerminal {
  environmentId: string;
  coreId: string;
  address: string;
  cwd: string | null;
  title?: string | undefined;
  terminalId?: string | undefined;
  paneId?: string | undefined;
}

/** Register focus from the displayed pane. Only the current publication can clear it. */
export function publishFocusedTerminal(stores: WorkbenchStores, terminal: FocusedTerminal) {
  const { navigationStore } = stores;
  navigationStore.setState({ focusedTerminal: terminal });
  return () => {
    if (navigationStore.getState().focusedTerminal === terminal) {
      navigationStore.setState({ focusedTerminal: undefined });
    }
  };
}

function focusedCwd(
  terminal: FocusedTerminal | undefined,
  environmentId: string,
  coreId: string,
): string | undefined {
  if (terminal?.environmentId !== environmentId || terminal.coreId !== coreId) return undefined;
  return terminal.cwd ?? undefined;
}

export function focusedTerminalCwd(stores: WorkbenchStores, environmentId: string, coreId: string) {
  return focusedCwd(stores.navigationStore.getState().focusedTerminal, environmentId, coreId);
}

export function useFocusedTerminalCwd(environmentId: string, coreId: string): string | undefined {
  const { navigationStore } = useWorkbenchStores();
  return useStore(navigationStore, ({ focusedTerminal }) =>
    focusedCwd(focusedTerminal, environmentId, coreId),
  );
}

export function useFocusedTerminal(): FocusedTerminal | undefined {
  return useStore(useWorkbenchStores().navigationStore, ({ focusedTerminal }) => focusedTerminal);
}
