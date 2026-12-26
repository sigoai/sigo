import type { ShortcutId } from "@sigo/keymap";
import type { LayoutSpace } from "@sigo/layout/contract";
import { flushSync } from "react-dom";

import { useShortcut } from "../keyboard/shortcuts.ts";
import type { CoreLayout, PaneDirection, PanePlace } from "./core-layout.ts";
import { typeInTab } from "./pane-keyboard.ts";
import type { PaneActions } from "./pane-menu.tsx";
import { paneNodes } from "./tab-stage.tsx";

const NUMBERED = [1, 2, 3, 4, 5, 6, 7, 8] as const;
const DIRECTIONS = ["left", "right", "up", "down"] as const satisfies readonly PaneDirection[];

/**
 * One key of the Space. While the Space shows, the key belongs to it even without a tab or a pane to
 * go to: the program in the terminal must not get a key that worked a moment ago.
 */
function SpaceKey({ id, run }: { id: ShortcutId; run: (() => void) | undefined }) {
  useShortcut(id, () => run?.(), { available: run !== undefined, availableNow: () => true });
  return null;
}

/** The tab, pane and split Commands of the Space in front. */
export function SpaceShortcuts({
  layout,
  space,
  front,
  focused,
  busy,
  canSplit,
  onShow,
  onNewTab,
  onCloseTab,
  panes: { split, close },
}: {
  layout: CoreLayout;
  space: LayoutSpace;
  front: string | undefined;
  /** The focused pane of the tab in front. */
  focused: string | undefined;
  /** A terminal is on its way. */
  busy: boolean;
  /** False where only one pane fits (rule M15). */
  canSplit: boolean;
  onShow: (tabId: string) => Promise<void>;
  onNewTab: () => void;
  onCloseTab: (tabId: string) => void;
  panes: PaneActions;
}) {
  const { tabs } = space;
  const index = tabs.findIndex(({ id }) => id === front);
  const tab = tabs[index];
  const panes = tab ? paneNodes(tab.root) : [];
  const pane = panes.find(({ id }) => id === focused) ?? panes[0];
  const place: PanePlace | undefined = tab &&
    pane && { spaceId: space.id, tabId: tab.id, paneId: pane.id };

  const showTab = (to: LayoutSpace["tabs"][number] | undefined) =>
    to && (() => void onShow(to.id).then(() => typeInTab(to.id)));
  const besideTab = (step: number) =>
    tabs.length > 1 ? tabs[(index + step + tabs.length) % tabs.length] : undefined;

  function focusPane(paneId: string | undefined) {
    if (!paneId || !tab) return;
    // The pane has to show before it can take the keyboard.
    flushSync(() => layout.focusPane(paneId));
    typeInTab(tab.id);
  }
  const several = panes.length > 1;
  const stepPane = (step: number) => {
    const at = panes.findIndex(({ id }) => id === pane?.id);
    focusPane(panes[(at + step + panes.length) % panes.length]?.id);
  };
  const splitTo = (direction: "right" | "down") =>
    place && canSplit && !busy
      ? () => split(place, direction, pane?.content?.terminal ?? null)
      : undefined;

  return (
    <>
      <SpaceKey id="new-tab" run={busy ? undefined : onNewTab} />
      <SpaceKey id="close-pane" run={place && (() => close(place))} />
      <SpaceKey id="close-tab" run={tab && (() => onCloseTab(tab.id))} />
      <SpaceKey id="split-right" run={splitTo("right")} />
      <SpaceKey id="split-down" run={splitTo("down")} />
      {NUMBERED.map((number) => (
        <SpaceKey key={number} id={`select-tab-${number}`} run={showTab(tabs[number - 1])} />
      ))}
      <SpaceKey id="select-last-tab" run={showTab(tabs.at(-1))} />
      <SpaceKey id="previous-tab" run={showTab(besideTab(-1))} />
      <SpaceKey id="next-tab" run={showTab(besideTab(1))} />
      <SpaceKey id="previous-pane" run={several ? () => stepPane(-1) : undefined} />
      <SpaceKey id="next-pane" run={several ? () => stepPane(1) : undefined} />
      {DIRECTIONS.map((direction) => (
        <SpaceKey
          key={direction}
          id={`focus-pane-${direction}`}
          run={several ? () => focusPane(layout.paneToward(direction)) : undefined}
        />
      ))}
    </>
  );
}
