import type { LayoutSpace } from "@sigo/layout/contract";
import { useStore } from "@sigo/state/react";
import { useLocation, useRouter, useSearch } from "@tanstack/react-router";
import { useEffect } from "react";

import { readFocusedPane } from "../environment/terminal-place.ts";
import type { CoreLayout } from "./core-layout.ts";
import { typeInTab } from "./pane-keyboard.ts";
import { paneNodes } from "./tab-stage.tsx";

/**
 * Keeps the focused pane of the tab in front and the history entry the same: a pane that the entry
 * names takes the focus, and a pane that takes it on the page is written to the entry.
 */
export function useFocusedPane(
  layout: CoreLayout,
  tab: LayoutSpace["tabs"][number] | undefined,
): void {
  const { history } = useRouter();
  const { tab: layoutTab } = useSearch({ strict: false });
  const named = useLocation({ select: ({ state }) => readFocusedPane(state)?.id });
  // Until the address names the tab in front, its entry belongs to another one.
  const front = tab?.id === layoutTab ? tab : undefined;
  const panes = front ? paneNodes(front.root) : [];
  const wanted = panes.find(({ id }) => id === named)?.id;
  const frontId = front?.id;
  useEffect(() => {
    if (!wanted || !frontId || layout.store.getState().focused[frontId] === wanted) return;
    // A link or the back button chose this pane, so typing goes to it.
    layout.focusPane(wanted);
    requestAnimationFrame(() => typeInTab(frontId));
  }, [layout, wanted, frontId]);

  const tabId = front?.id;
  const focused = useStore(layout.store, (state) => (tabId ? state.focused[tabId] : undefined));
  const shown = panes.find(({ id }) => id === focused) ?? panes[0];
  const id = shown?.id;
  const terminalId = shown?.content?.terminal ?? undefined;
  useEffect(() => {
    if (!tabId || !id) return;
    // The effect above may have moved the focus after this render.
    const now = layout.store.getState().focused[tabId];
    if (now && now !== id) return;
    const { href, state } = history.location;
    const written = readFocusedPane(state);
    if (written?.id === id && written.terminalId === terminalId) return;
    history.replace(href, { ...state, focusedPane: { id, terminalId } });
  }, [layout, history, tabId, id, terminalId, named]);
}
