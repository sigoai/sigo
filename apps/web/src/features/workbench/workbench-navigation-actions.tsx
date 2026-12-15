import { PANE_NAVIGATION_ACTIONS, TAB_NAVIGATION_ACTIONS, type ShortcutId } from "@sigo/keymap";
import type { LayoutNode } from "@sigo/layout/contract";
import { useLayoutEffect, useState } from "react";

import { pausePaneInput } from "./pane-requests.ts";
import { useShortcut } from "./shortcuts.ts";
import {
  paneNavigationTarget,
  tabNavigationTarget,
  type PaneNavigationAction,
  type VisiblePane,
} from "./workbench-navigation.ts";
import { useWorkbenchOverlays } from "./workbench-overlays.tsx";

type Tab = { id: string; name: string };

export function visiblePanel(spaceId: string, tabId: string) {
  const selector = `.workbench-tree[data-scene-space="${CSS.escape(spaceId)}"][data-scene-tab="${CSS.escape(tabId)}"]:not([hidden], [inert])`;
  return (
    Array.from(document.querySelectorAll(selector)).find((panel) => {
      const role = panel.closest("[data-scene-role]")?.getAttribute("data-scene-role");
      return role === undefined || role === "active";
    }) ?? null
  );
}

function visiblePanes(panel: Element | null) {
  const leaves = Array.from(panel?.querySelectorAll<HTMLElement>("[data-layout-pane]") ?? []);
  return leaves.flatMap((element) => {
    const id = element.dataset.layoutPane;
    const bounds = element.getBoundingClientRect();
    return id && bounds.width > 0 && bounds.height > 0 ? [{ id, bounds, element }] : [];
  });
}

function usePaneTargets(
  spaceId: string,
  tabId: string,
  focused: string,
  blocked: boolean,
  root: LayoutNode,
  expanded: string | undefined,
) {
  const [targets, setTargets] = useState<{
    scope: string;
    ids: (string | undefined)[];
  }>();
  const scope = JSON.stringify([spaceId, tabId, focused]);
  useLayoutEffect(() => {
    if (blocked || !focused) return;
    const panel = visiblePanel(spaceId, tabId);
    if (!panel) return;
    const measure = (panes: readonly VisiblePane[]) => {
      const ids = PANE_NAVIGATION_ACTIONS.map((id) => paneNavigationTarget(panes, focused, id));
      setTargets((previous) =>
        previous?.scope === scope && previous.ids.every((id, index) => id === ids[index])
          ? previous
          : { scope, ids },
      );
    };
    const resize = new ResizeObserver(() => measure(visiblePanes(panel)));
    resize.observe(panel);
    for (const leaf of panel.querySelectorAll("[data-layout-pane]")) resize.observe(leaf);
    return () => resize.disconnect();
  }, [blocked, expanded, focused, root, scope, spaceId, tabId]);
  return targets?.scope === scope ? targets.ids : [];
}

export function WorkbenchNavigation({
  spaceId,
  tabId,
  tabs,
  root,
  expanded,
  focused,
  target,
  blocked,
  selectTab,
  focusPane,
}: {
  spaceId: string;
  tabId: string;
  tabs: readonly Tab[];
  root: LayoutNode;
  expanded: string | undefined;
  focused: string;
  target: string;
  blocked: string | undefined;
  selectTab: (tabId: string, keyboard: boolean) => void | false;
  focusPane: (request: {
    paneId: string;
    element: HTMLElement;
    input: boolean;
    resumeSource: (() => void) | undefined;
  }) => void;
}) {
  const destinations = usePaneTargets(spaceId, tabId, focused, !!blocked, root, expanded);
  const { paletteOpenedFromInput } = useWorkbenchOverlays();
  const tabIds = tabs.map(({ id }) => id);

  function movePane(action: PaneNavigationAction, expected: string) {
    const panes = visiblePanes(visiblePanel(spaceId, tabId));
    if (paneNavigationTarget(panes, focused, action) !== expected) return false;
    const destination = panes.find(({ id }) => id === expected);
    if (!destination) return false;
    const input =
      !!document.activeElement?.closest("[data-terminal-input-active]") || paletteOpenedFromInput();
    const source = panes
      .find(({ id }) => id === focused)
      ?.element.querySelector(".terminal-viewport");
    const resumeSource = source ? pausePaneInput(source) : undefined;
    // While the target is not painted yet, keep focus on the visible Pane container until this generation's input focus request settles.
    destination.element.focus({ preventScroll: true });
    focusPane({ paneId: expected, element: destination.element, input, resumeSource });
  }

  return (
    <>
      {TAB_NAVIGATION_ACTIONS.map((id) => {
        const candidate = tabNavigationTarget(tabIds, tabId, id);
        const cyclic = id === "previous-tab" || id === "next-tab";
        const reason = cyclic
          ? "No other tabs in this Space"
          : !candidate &&
              (id === "select-last-tab"
                ? tabIds.at(-1) === tabId
                : tabIds[TAB_NAVIGATION_ACTIONS.indexOf(id) - 2] === tabId)
            ? "This tab is already selected"
            : "No tab at this position";
        return (
          <NavigationAction
            key={id}
            id={id}
            scope={target}
            candidate={candidate}
            targetLabel={tabs.find((item) => item.id === candidate)?.name}
            unavailable={blocked ?? (!candidate ? reason : undefined)}
            run={selectTab}
          />
        );
      })}
      {PANE_NAVIGATION_ACTIONS.map((id, index) => {
        const candidate = destinations[index];
        return (
          <NavigationAction
            key={id}
            id={id}
            scope={JSON.stringify([target, tabId, focused])}
            candidate={candidate}
            unavailable={
              blocked ??
              (!candidate
                ? id === "previous-pane" || id === "next-pane"
                  ? "No other visible panes in this tab"
                  : "No adjacent pane in that direction"
                : undefined)
            }
            run={(paneId) => movePane(id, paneId)}
          />
        );
      })}
    </>
  );
}

function NavigationAction({
  id,
  scope,
  candidate,
  targetLabel,
  unavailable,
  run,
}: {
  id: ShortcutId;
  scope: string;
  candidate: string | undefined;
  targetLabel?: string | undefined;
  unavailable: string | undefined;
  run: (id: string, keyboard: boolean) => void | false;
}) {
  useShortcut(
    id,
    (source) => (candidate && !unavailable ? run(candidate, source === "keyboard") : false),
    {
      available: !unavailable && !!candidate,
      target: JSON.stringify([scope, candidate]),
      ...(targetLabel && { targetLabel }),
      ...(unavailable && { unavailableReason: unavailable }),
    },
  );
  return null;
}
