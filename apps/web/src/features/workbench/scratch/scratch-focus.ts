import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";

// Coordinates ownership of `toggle-pane-zoom` between the active Scratch sheet and WorkspaceLayout
// so `shortcuts.ts` always observes at most one registered handler (`handlers.get(id).size === 1`).
const activeOwners = new Set<symbol>();
const scratchFocusStore = createStore<{ readonly focused: boolean }>(() => ({ focused: false }));

export function claimScratchFocus(owner: symbol): void {
  const hadOwner = activeOwners.size > 0;
  activeOwners.add(owner);
  if (!hadOwner) scratchFocusStore.setState({ focused: true });
}

export function releaseScratchFocus(owner: symbol): void {
  if (!activeOwners.delete(owner)) return;
  if (activeOwners.size === 0) scratchFocusStore.setState({ focused: false });
}

export function useScratchFocused(): boolean {
  return useStore(scratchFocusStore, ({ focused }) => focused);
}
