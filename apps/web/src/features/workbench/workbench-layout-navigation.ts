import { tabLabel } from "@sigo/terminals/contract";
import { useLayoutEffect } from "react";

// Pane navigation and lifecycle shortcuts for one core workbench: zoom toggle, split/close/end
// shortcuts, Tab selection, and the pending focus handoff for new panes.
import { captureFocus } from "./focus-return.ts";
import { containsPane } from "./layout-tree.tsx";
import { cancelPaneNavigation } from "./pane-requests.ts";
import { pausePaneInput, requestPaneFocus } from "./pane-requests.ts";
import { useScratchFocused } from "./scratch/scratch-focus.ts";
import { useShortcut } from "./shortcuts.ts";
import { paneTerminals } from "./tab-status.ts";
import type { LayoutEditing } from "./workbench-layout-editing.ts";
import type { WorkbenchPanes } from "./workbench-layout-panes.ts";
import type { WorkbenchScene } from "./workbench-layout-scene.ts";
import type { WorkbenchSpaces } from "./workbench-layout-spaces.ts";
import { visiblePanel } from "./workbench-navigation-actions.tsx";

export function useWorkbenchNavigation(
  scene: WorkbenchScene,
  editing: LayoutEditing,
  panes: WorkbenchPanes,
  spaces: WorkbenchSpaces,
) {
  const { canSplit } = editing;
  const { split, close, closeKeeping, endTerminal } = panes;
  const { paneTarget } = spaces;
  const {
    core,
    environmentId,
    openWorkbench,
    stores,
    setZoom,
    pendingPaneFocusRef,
    focusPane,
    space,
    tab,
    zoomable,
    expanded,
    focused,
    focusedNode,
    zoomBlocked,
    disabled,
    layoutEditBlocked,
  } = scene;

  const splitTarget = { available: canSplit, ...(paneTarget && { target: paneTarget }) };
  const canZoom = !zoomBlocked && zoomable;
  function toggleZoom(paneId: string) {
    if (!canZoom || !space || !tab || !containsPane(tab.root, paneId)) return false;
    if (expanded) {
      setZoom(undefined);
      return;
    }
    const active = document.activeElement;
    const source = active?.closest(".terminal-viewport");
    if (
      source &&
      source.closest("[data-layout-pane]")?.getAttribute("data-layout-pane") !== paneId
    ) {
      const resume = pausePaneInput(source);
      requestAnimationFrame(resume);
    }
    focusPane(paneId);
    setZoom({ spaceId: space.id, tabId: tab.id, paneId });
  }
  const scratchFocused = useScratchFocused();
  useShortcut("toggle-pane-zoom", () => (focused ? toggleZoom(focused) : false), {
    available: canZoom && !!focusedNode,
    registered: !scratchFocused,
    ...(paneTarget && { target: paneTarget }),
  });
  useShortcut("split-right", () => split("right"), splitTarget);
  useShortcut("split-down", () => split("down"), splitTarget);
  useShortcut("split-left", () => split("left"), splitTarget);
  useShortcut("split-up", () => split("up"), splitTarget);
  useShortcut(
    "close-pane",
    () => {
      return focused ? close(focused) : false;
    },
    {
      available: !disabled && !!space && !!tab && !!focused && focusedNode?.type === "block",
      ...(paneTarget && { target: paneTarget }),
    },
  );
  const endAddress = focusedNode?.type === "block" ? focusedNode.content?.terminal : undefined;
  const endUnavailable = endAddress ? layoutEditBlocked : "No terminal in current pane";
  useShortcut("end-terminal", () => (focused ? endTerminal(focused) : false), {
    available: !endUnavailable,
    ...(paneTarget && endAddress && { target: JSON.stringify([paneTarget, endAddress]) }),
    ...(endUnavailable && { unavailableReason: endUnavailable }),
  });

  function selectTab(tabId: string, focus?: "output", inSpace = space, current = tab?.id) {
    if (!inSpace) return;
    if (tabId !== current) cancelPaneNavigation(stores);
    openWorkbench(
      {
        kind: "workbench",
        environmentId,
        coreId: core.coreId,
        spaceId: inSpace.id,
        tabId,
      },
      undefined,
      focus,
    );
    if (inSpace === space && tabId === tab?.id) setZoom(undefined);
  }

  function navigateTab(tabId: string, keyboard: boolean) {
    if (!space) return false;
    const target = space.tabs.find(({ id }) => id === tabId);
    if (!target || tabId === tab?.id) return false;
    selectTab(tabId, keyboard ? undefined : "output");
  }

  useLayoutEffect(() => {
    const request = pendingPaneFocusRef.current;
    if (!request) return;
    pendingPaneFocusRef.current = undefined;
    if (request.spaceId !== space?.id || request.tabId !== tab?.id || request.paneId !== focused)
      return;
    const active = captureFocus();
    if (active && active !== request.opener) return;
    // Focus the Pane container before the screen arrives; a late-arriving screen only takes over while the container still holds focus.
    const anchor = visiblePanel(request.spaceId, request.tabId)?.querySelector<HTMLElement>(
      `[data-layout-pane="${CSS.escape(request.paneId)}"]`,
    );
    anchor?.focus({ preventScroll: true });
    if (anchor && document.activeElement === anchor)
      requestPaneFocus(
        stores,
        {
          environmentId,
          coreId: core.coreId,
          spaceId: request.spaceId,
          tabId: request.tabId,
          paneId: request.paneId,
        },
        request.input,
        { target: anchor },
      );
  }, [environmentId, core.coreId, space?.id, tab?.id, focused, stores, pendingPaneFocusRef]);

  /** After closing the selected Tab, select the Tab to its right (or left if none), matching browser tabs. */
  function closeTab(tabId: string, inSpace = space, current = tab?.id) {
    if (!inSpace) return;
    const index = inSpace.tabs.findIndex(({ id }) => id === tabId);
    const closing = inSpace.tabs[index];
    if (!closing) return;
    const neighbour = inSpace.tabs[index + 1] ?? inSpace.tabs[index - 1];
    closeKeeping(
      { kind: "close-tab", spaceId: inSpace.id, tabId, disposition: "keep" },
      tabLabel({ name: closing.name, panes: paneTerminals(closing.root) }, core.terminals),
      () => {
        if (tabId === current && neighbour) selectTab(neighbour.id, undefined, inSpace, current);
      },
    );
  }

  return {
    canZoom,
    toggleZoom,
    splitTarget,
    selectTab,
    navigateTab,
    closeTab,
  };
}

export type WorkbenchNavigation = ReturnType<typeof useWorkbenchNavigation>;
