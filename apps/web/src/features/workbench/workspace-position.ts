import { useStore } from "@sigo/state/react";
import { useLayoutEffect } from "react";

import { useWorkbenchStores, type WorkbenchStores } from "./workbench-stores.tsx";

export interface SpaceTabTarget {
  environmentId: string;
  coreId: string;
  spaceId: string;
  tabId: string;
}

export interface PanePosition {
  spaceId: string;
  tabId: string;
  paneId: string;
}

export interface WorkspacePosition extends SpaceTabTarget {
  paneId: string | undefined;
  expanded: string | undefined;
}

export function subscribeWorkspacePosition(stores: WorkbenchStores, listener: () => void) {
  return stores.chromeStore.subscribe((next, previous) => {
    if (next.position !== previous.position) listener();
  });
}

export function useDisplayedPosition(needed: boolean) {
  return useStore(useWorkbenchStores().chromeStore, ({ position }) =>
    needed ? position : undefined,
  );
}

/** Returns the displayed Tab and focused Pane at the moment of the user's click. */
export function workspacePosition(stores: WorkbenchStores): WorkspacePosition | undefined {
  return stores.chromeStore.getState().position;
}

export function useWorkspacePosition(
  environmentId: string,
  coreId: string,
  spaceId: string | undefined,
  tabId: string | undefined,
  paneId: string | undefined,
  expanded: string | undefined,
) {
  const { chromeStore } = useWorkbenchStores();
  useLayoutEffect(() => {
    if (!spaceId || !tabId) return;
    const current = { environmentId, coreId, spaceId, tabId, paneId, expanded };
    chromeStore.setState({ position: current });
    return () => {
      if (chromeStore.getState().position === current)
        chromeStore.setState({ position: undefined });
    };
  }, [environmentId, coreId, spaceId, tabId, paneId, expanded, chromeStore]);
}
