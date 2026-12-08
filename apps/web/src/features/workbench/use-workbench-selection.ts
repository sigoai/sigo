// React selectors for the workbench selection store (SIGO-290): each sidebar row, tab, and Inbox row subscribes
// only to whether it is selected, so a selection change rerenders only the newly selected and deselected rows.
import { useSyncExternalStore } from "react";

import { useWindowScene } from "./window-scene.ts";
import {
  choiceSelectsSpace,
  choiceSelectsTab,
  choiceSelectsTerminal,
} from "./workbench-selection.ts";

interface SpaceKey {
  readonly environmentId: string;
  readonly coreId: string;
  readonly spaceId: string;
}

/** Whether this Space is selected: follow the in-place selection if present, otherwise use the caller's fallback (already shown in the URL). */
export function useSpaceChosen(space: SpaceKey, fallback: boolean): boolean {
  const { selection } = useWindowScene();
  // Include the fallback in the snapshot: when selection moves from none to another row, the result stays equal and this row does not rerender (SIGO-296).
  return useSyncExternalStore(
    selection.subscribe,
    () => choiceSelectsSpace(selection.choice(), space) ?? fallback,
  );
}

/** Whether this Tab is selected (driven by the store only when selection is in its Space; otherwise uses the caller's fallback). */
export function useTabChosen(
  space: SpaceKey | undefined,
  tabId: string,
  fallback: boolean,
): boolean {
  const { selection } = useWindowScene();
  return useSyncExternalStore(
    selection.subscribe,
    () => (space && choiceSelectsTab(selection.choice(), space, tabId)) ?? fallback,
  );
}

/** Whether this terminal is highlighted in Inbox: uses the store right after in-place selection, then follows the caller's fallback once the workspace settles focus. */
export function useTerminalChosen(
  terminal: { readonly environmentId: string; readonly coreId: string; readonly address: string },
  fallback: boolean,
): boolean {
  const { selection } = useWindowScene();
  return useSyncExternalStore(
    selection.subscribe,
    () => choiceSelectsTerminal(selection.choice(), terminal) ?? fallback,
  );
}
