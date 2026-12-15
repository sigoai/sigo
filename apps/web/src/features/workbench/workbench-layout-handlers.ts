import { useInsertionEffect, useLayoutEffect, useState } from "react";
// Pane action handlers passed to memoized Tab panels via a stable reference (SIGO-298). Each render
// swaps in the current implementations after commit, and each Pane subscribes to its own Inbox entry.
import { toast } from "sonner";

import { focusedDivider } from "./layout-tree.tsx";
import { PaneInbox } from "./pane-inbox.ts";
import { cancelPaneNavigation } from "./pane-requests.ts";
import type { WorkbenchArrangement } from "./workbench-layout-arrangement.tsx";
import type { LayoutEditing } from "./workbench-layout-editing.ts";
import type { WorkbenchNavigation } from "./workbench-layout-navigation.ts";
import type { WorkbenchPanes } from "./workbench-layout-panes.ts";
import type { WorkbenchScene } from "./workbench-layout-scene.ts";
import { PaneActions, type PaneActionHandlers } from "./workbench-tab-panel.tsx";

export function useWorkbenchPaneHandlers(
  scene: WorkbenchScene,
  editing: LayoutEditing,
  panes: WorkbenchPanes,
  navigation: WorkbenchNavigation,
  arrangement: WorkbenchArrangement,
) {
  const { submit, renamePane } = editing;
  const { split, close, endTerminal, reportViewers } = panes;
  const { toggleZoom } = navigation;
  const { adjustment, movePane } = arrangement;
  const {
    refreshTerminals,
    windowRole,
    stores,
    refreshLayout,
    inbox,
    focusPane,
    coreLink,
    machineOffline,
  } = scene;

  // Pane operations are passed to memoized Tab panels via a stable reference (SIGO-298), swapping in this render's implementation after each commit.
  const handlers: PaneActionHandlers = {
    focus(paneId) {
      if (windowRole !== "active") return;
      cancelPaneNavigation(stores, paneId);
      focusPane(paneId);
    },
    toggleZoom,
    split: (direction, paneId) => {
      split(direction, paneId);
    },
    close,
    rename: (intent) => {
      if (coreLink.lost || machineOffline || renamePane(intent) === false)
        toast.error("Pane name could not be saved. Layout is unavailable.");
    },
    end: endTerminal,
    viewers: reportViewers,
    startResize(root, paneId) {
      const divider = focusedDivider(root, paneId);
      if (divider) adjustment.resize(divider);
    },
    adjust: (target, element) => adjustment.resize(target, element),
    resizeSplit: (spaceId, tabId, { splitId, sizes }) =>
      submit({ kind: "resize-split", spaceId, tabId, splitId, sizes }),
    movePane,
    refreshTerminals,
    refreshLayout,
  };
  const [paneActions] = useState(() => new PaneActions());
  // Each Pane subscribes to its own terminal's Inbox entry (SIGO-298 deviation 3): entry changes bypass Tab panel props so mounted panels do not re-render.
  const [paneInbox] = useState(() => new PaneInbox());
  const inboxEntries = inbox?.entries;
  useLayoutEffect(() => {
    paneInbox.set(inboxEntries ?? []);
  }, [paneInbox, inboxEntries]);
  // Swap during insertion phase: runs before child layout effects (Panes may report viewers on mount).
  useInsertionEffect(() => {
    paneActions.update(handlers);
  });

  return { paneActions, paneInbox, inboxEntries };
}

export type WorkbenchPaneHandlers = ReturnType<typeof useWorkbenchPaneHandlers>;
