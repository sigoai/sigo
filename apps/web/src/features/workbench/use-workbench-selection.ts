// React selectors for the workbench selection store (SIGO-290): each sidebar row, tab, and Inbox row subscribes
// only to whether it is selected, so a selection change rerenders only the newly selected and deselected rows.
import { useStore } from "@sigo/state/react";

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
  return useStore(selection.store, ({ choice }) => choiceSelectsSpace(choice, space) ?? fallback);
}

/** Whether this Tab is selected (driven by the store only when selection is in its Space; otherwise uses the caller's fallback). */
export function useTabChosen(
  space: SpaceKey | undefined,
  tabId: string,
  fallback: boolean,
): boolean {
  const { selection } = useWindowScene();
  return useStore(
    selection.store,
    ({ choice }) => (space && choiceSelectsTab(choice, space, tabId)) ?? fallback,
  );
}

/** Whether this terminal is highlighted in Inbox: uses the store right after in-place selection, then follows the caller's fallback once the workbench settles focus. */
export function useTerminalChosen(
  terminal: {
    readonly environmentId: string;
    readonly coreId: string;
    readonly terminalId: string;
  },
  fallback: boolean,
): boolean {
  const { selection } = useWindowScene();
  return useStore(
    selection.store,
    ({ choice }) => choiceSelectsTerminal(choice, terminal) ?? fallback,
  );
}
