import { useLayoutEffect, useSyncExternalStore } from "react";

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

interface WorkspacePosition extends SpaceTabTarget {
  paneId: string | undefined;
  expanded: string | undefined;
}

let position: WorkspacePosition | undefined;

const listeners = new Set<() => void>();
function setPosition(next: WorkspacePosition | undefined) {
  position = next;
  for (const listener of listeners) listener();
}
export function subscribeWorkspacePosition(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const noPosition = () => undefined;

export function useDisplayedPosition(needed: boolean) {
  return useSyncExternalStore(subscribeWorkspacePosition, needed ? workspacePosition : noPosition);
}

/** Returns the displayed Tab and focused Pane at the moment of the user's click. */
export function workspacePosition(): WorkspacePosition | undefined {
  return position;
}

export function useWorkspacePosition(
  environmentId: string,
  coreId: string,
  spaceId: string | undefined,
  tabId: string | undefined,
  paneId: string | undefined,
  expanded: string | undefined,
) {
  useLayoutEffect(() => {
    if (!spaceId || !tabId) return;
    const current = { environmentId, coreId, spaceId, tabId, paneId, expanded };
    setPosition(current);
    return () => {
      if (position === current) setPosition(undefined);
    };
  }, [environmentId, coreId, spaceId, tabId, paneId, expanded]);
}
