// Scene state for one mounted core workbench: selection/zoom/focus derivation, layout and runtime
// wiring, and the stage element. Everything the presentation, editing, pane-action, and view layers
// need is returned as one object so those layers stay focused on their own responsibility.
import { spaceName as resolveSpaceName } from "@sigo/layout/client";
import type { LayoutSpace } from "@sigo/layout/contract";
import type { ControlHolder, TerminalDirectory } from "@sigo/terminals/contract";
import { useQueryClient } from "@tanstack/react-query";
import {
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useComputerInbox } from "../inbox/inbox-api.ts";
import { useAppearance } from "../settings/appearance.ts";
import { terminalFontFamily } from "../settings/terminal-appearance.ts";
import { tabKey, type TabKey } from "./canvas-stage.ts";
import { rememberWorktreeVisit } from "./compact-worktree.ts";
import { useComputers } from "./computers.ts";
import { useCoreLink } from "./core-link.ts";
import { useLayout, useLayoutPushAvailable, useMovePaneUnsupported } from "./layout-api.ts";
import { layoutReadable } from "./layout-status.ts";
import { containsPane, findPane } from "./layout-tree.tsx";
import { isMachineTargetOffline, useMachineTargetRecovery } from "./machine-target-status.ts";
import { usePaneFocusRecovery } from "./pane-focus-recovery.ts";
import { requestPaneFocus } from "./pane-requests.ts";
import { useRuntimeScope } from "./terminal-runtime/use-terminal-runtime.ts";
import { useCanvasStage } from "./use-canvas-stage.ts";
import { useOpenScene } from "./use-open-scene.ts";
import { useWindowScene, WindowSceneRole } from "./window-scene.ts";
import { firstPane } from "./workbench-area-frame.tsx";
import { usePageVisible } from "./workbench-area-frame.tsx";
import { useComputerClient, useWorkbench } from "./workbench-context.ts";
import { directCreateKind } from "./workbench-layout-intent.ts";
import { visiblePanel } from "./workbench-navigation-actions.tsx";
import { useWorkbenchPosition } from "./workbench-position.ts";
import { useWorkbenchStores } from "./workbench-stores.tsx";
import { paneIds } from "./workbench-tab-panel.tsx";

export type Core = TerminalDirectory["cores"][number];
export type TabSelection = { spaceId: string; tabId?: string };

export interface WorkbenchCoreProps {
  directory: TerminalDirectory;
  computerActive: boolean;
  core: Core;
  workbenchActive: boolean;
  spaceId: string | undefined;
  sidebarCollapsed: boolean;
  refreshTerminals: () => void;
  leading: ReactNode;
  filesToggle?: ReactNode;
  notices: ReactNode;
}

export function useWorkbenchScene({
  directory,
  computerActive,
  core,
  workbenchActive,
  spaceId,
  sidebarCollapsed,
  refreshTerminals,
  leading,
  filesToggle,
  notices,
}: WorkbenchCoreProps) {
  const { environmentId } = directory;
  const windowRole = use(WindowSceneRole);
  // Under a local Environment connection, "This computer" is another Pane (Desktop or local browser).
  const workbench = useWorkbench();
  const onThisComputer = workbench.localEnvironmentId !== undefined;
  const openWorkbench = useOpenScene();
  const client = useComputerClient(environmentId);
  // All Tabs of all Spaces stay mounted (ADR-0028); switching presents in place (SIGO-290) without going through scene preparation and publish gates.
  const stores = useWorkbenchStores();
  const windowScene = useWindowScene();
  // Selection store (SIGO-290): sidebar rows, Tabs, and Inbox rows each subscribe individually so a click frame only re-renders them;
  // the whole workbench (all mounted Tabs and Panes) re-renders on a deferred value instead of crowding the click frame. When the Tab bar switches Spaces, it needs the new Space's Tabs in the same frame using the immediate value.
  // The workbench does not subscribe to the selection store (SIGO-298): in-place presentation synchronously updates this component's state (which Space, Tab, and focused Pane are shown) inside the click handler;
  // mounted Tab panels skip via memo so only the outgoing and incoming foreground Tabs re-render, while sidebar rows, Tabs, and Inbox rows each subscribe to the store.
  // `presented` is the Space shown by in-place presentation ahead of the URL, matching once the URL catches up.
  const [presented, setPresented] = useState<string | undefined>(() => {
    const choice = windowScene.selection.choice();
    if (!choice) return undefined;
    return choice.environmentId === environmentId && choice.coreId === core.coreId
      ? choice.spaceId
      : undefined;
  });
  // Selection cleared (full handoff published, workbench unmounted): fall back to URL-driven display. Only updates state when cleared, avoiding re-renders on every selection.
  useEffect(
    () =>
      stores.navigationStore.subscribe((next, previous) => {
        if (!next.choice && previous.choice) setPresented(undefined);
      }),
    [stores],
  );
  // When the local core disconnects, the workbench banner explains it; avoid duplicating unreadable-layout notices.
  const coreLink = useCoreLink();
  const machineOffline = isMachineTargetOffline(core.machine);
  const machineRecoveries = useMachineTargetRecovery(core.coreId, core.machine);
  // Do not poll layout while the Computer or machine is unreachable; coreLink and machine.state re-enable polling upon recovery (SIGO-195 review A5).
  const {
    layout,
    edit,
    movePane: submitMovePane,
    renamePane: submitPaneRename,
    refresh: refreshLayout,
  } = useLayout(
    client,
    core.coreId,
    computerActive && !coreLink.lost && layoutReadable("online", core.machine),
  );
  const movePaneUnsupported = useMovePaneUnsupported(environmentId);
  const cache = useQueryClient();
  // New terminals can target other online Computers under the Account (F6b); after creation, router switches to that Computer's workbench.
  const { computers } = useComputers(directory);
  const { inbox } = useComputerInbox(environmentId, computerActive);
  // Space is selected from the sidebar via the URL; this only tracks the selected Tab per Space. When switching here after creating a terminal from a terminal page or another core,
  // select the Tab containing the new Pane waiting for focus (which Tab that is is unknown until layout loads, so track by paneId).
  const [selection, setSelection] = useState<
    TabSelection & { remembered: ReadonlyMap<string, string> }
  >(() => ({ spaceId: "", remembered: new Map() }));
  function select(next: TabSelection) {
    setSelection(({ remembered }) => ({
      ...next,
      remembered: next.tabId ? new Map(remembered).set(next.spaceId, next.tabId) : remembered,
    }));
  }

  const [zoom, setZoom] = useState<{ spaceId: string; tabId: string; paneId: string }>();
  const lastZoomRef = useRef(zoom);
  const zoomOwnsFocusRef = useRef(false);
  const pendingPaneFocusRef = useRef<
    | {
        spaceId: string;
        tabId: string;
        paneId: string;
        opener: HTMLElement | null;
        input?: true;
      }
    | undefined
  >(undefined);
  const [focusedPanes, setFocusedPanes] = useState<ReadonlyMap<TabKey, string>>(() => new Map());
  // Presence projection (SIGO-115): other viewers received per Pane, keyed by paneId; the Tab bar merges those in the selected Tab.
  const [paneViewers, setPaneViewers] = useState<Record<string, readonly ControlHolder[]>>({});
  // New terminal dialog (ADR-0008): opened via sidebar `+`, Command Palette, or Desktop menu.
  const [creating, setCreating] = useState(false);
  const [ending, setEnding] = useState<{
    spaceId: string;
    tabId: string;
    paneId: string;
    address: string;
  }>();
  // Focus before opening the New Terminal dialog; restored on cancel (the dialog has no Trigger so Radix cannot restore it itself).
  const creatingOpenerRef = useRef<HTMLElement | null>(null);
  const submittingRef = useRef(false);

  const spaces = layout.data?.value?.spaces ?? [];
  // In-place selection leads the URL: URL updates follow behind.
  const shownSpaceId = presented ?? spaceId;
  const space = spaces.find(({ id }) => id === shownSpaceId) ?? spaces[0];
  // Unnamed display name matches sidebar Spaces: auto-named from checkout/first-terminal location, falling back to Space N.
  const spaceName = space && resolveSpaceName(space, spaces.indexOf(space), layout.data ?? {});
  const selectedTab =
    space &&
    (selection.spaceId === space.id ? selection.tabId : selection.remembered.get(space.id));
  const chosenTab = space?.tabs.find(({ id }) => id === selectedTab);
  const tab = chosenTab ?? space?.tabs[0];
  // Pin the Tab shown by default (SIGO-364): otherwise another device reordering Tabs moves this window to whichever Tab is now first,
  // and the Tab left behind turns into a background Tab whose terminals get presized while other devices still show them.
  if (space && tab && !chosenTab) select({ spaceId: space.id, tabId: tab.id });
  const pushAvailable = useLayoutPushAvailable(client, core.coreId);
  // When query transport fails, an active push stream with a received snapshot may still update layout; permission and protocol errors continue to block handoffs.
  const layoutUnavailable =
    layout.isError && !(layout.data && pushAvailable && layout.error instanceof TypeError);
  const layoutEditBlocked = edit.isPending
    ? "Saving layout changes"
    : !layout.data || layoutUnavailable
      ? "Layout is currently not editable"
      : undefined;
  const disabled = layoutEditBlocked !== undefined;
  const editedIntent = edit.variables?.intent;
  const showEditError =
    edit.isError &&
    !edit.variables?.preview &&
    directCreateKind(editedIntent) === undefined &&
    editedIntent?.kind !== "move-pane";
  const zoomable = !!tab && paneIds(tab.root).length > 1;
  const expanded =
    zoom &&
    space?.id === zoom.spaceId &&
    tab?.id === zoom.tabId &&
    zoomable &&
    containsPane(tab.root, zoom.paneId)
      ? zoom.paneId
      : undefined;
  if (zoom && !expanded) setZoom(undefined);
  function resolveFocusedPane(spaceId: string, tab: LayoutSpace["tabs"][number]) {
    const remembered = focusedPanes.get(tabKey(spaceId, tab.id));
    return remembered && containsPane(tab.root, remembered) ? remembered : firstPane(tab.root);
  }

  function focusPane(paneId: string, key = space && tab && tabKey(space.id, tab.id)) {
    if (!key) return;
    setFocusedPanes((previous) =>
      previous.get(key) === paneId ? previous : new Map(previous).set(key, paneId),
    );
  }

  const focused = space && tab && (expanded ?? resolveFocusedPane(space.id, tab));
  const focusedNode = tab && focused ? findPane(tab.root, focused) : undefined;
  useWorkbenchPosition(
    environmentId,
    core.coreId,
    windowRole === "hidden" ? undefined : space?.id,
    tab?.id,
    focused,
    expanded,
  );
  const repository = space && layout.data?.repositories?.[space.id];
  const checkoutPath = repository?.checkout.path;
  const activeSpaceId = space?.id;
  const activeTabId = tab?.id;
  useLayoutEffect(() => {
    if (windowRole === "active" && activeSpaceId && activeTabId)
      rememberWorktreeVisit(
        { environmentId, coreId: core.coreId, spaceId: activeSpaceId },
        activeTabId,
        checkoutPath,
      );
  }, [activeSpaceId, activeTabId, checkoutPath, core.coreId, environmentId, windowRole]);
  const zoomBlocked = coreLink.lost || layoutUnavailable;
  const restoreLayoutFocus = useEffectEvent((previous: NonNullable<typeof zoom>) => {
    if (
      previous.spaceId !== space?.id ||
      !tab ||
      !focused ||
      (previous.tabId !== tab.id && space.tabs.some(({ id }) => id === previous.tabId)) ||
      document.activeElement !== document.body
    )
      return;
    focusLayoutPane(false);
  });
  /** Focus the current Tab's focused Pane: focus the Pane container first, then hand off to the terminal once painted (entering input when `input` is true). */
  function focusLayoutPane(input: boolean) {
    if (!space || !tab || !focused) return;
    const anchor = visiblePanel(space.id, tab.id)?.querySelector<HTMLElement>(
      `[data-layout-pane="${CSS.escape(focused)}"]`,
    );
    if (!anchor) return;
    anchor.focus({ preventScroll: true });
    if (document.activeElement === anchor && anchor.querySelector(".terminal-viewport"))
      requestPaneFocus(
        stores,
        { environmentId, coreId: core.coreId, spaceId: space.id, tabId: tab.id, paneId: focused },
        input,
        { target: anchor },
      );
  }
  useLayoutEffect(() => {
    const previous = lastZoomRef.current;
    lastZoomRef.current = zoom;
    if (!zoom) {
      if (previous && zoomOwnsFocusRef.current && !pendingPaneFocusRef.current)
        restoreLayoutFocus(previous);
      zoomOwnsFocusRef.current = false;
      return;
    }
    function owns(element: Element | null) {
      const pane = element?.closest("[data-layout-pane]");
      const panel = pane?.closest("[data-scene-space][data-scene-tab]");
      return (
        pane?.getAttribute("data-layout-pane") === zoom?.paneId &&
        panel?.getAttribute("data-scene-space") === zoom?.spaceId &&
        panel?.getAttribute("data-scene-tab") === zoom?.tabId
      );
    }
    zoomOwnsFocusRef.current = owns(document.activeElement);
    function changeFocus(event: Event) {
      zoomOwnsFocusRef.current = event.target instanceof Element && owns(event.target);
    }
    document.addEventListener("focusin", changeFocus, true);
    document.addEventListener("pointerdown", changeFocus, true);
    return () => {
      document.removeEventListener("focusin", changeFocus, true);
      document.removeEventListener("pointerdown", changeFocus, true);
    };
  }, [zoom]);
  const panes = useRef<HTMLDivElement>(null);
  // Single canvas (ADR-0028, SIGO-286): one canvas in the main region with layout computed by the client layout engine.
  // While this layer is hidden behind a standalone terminal page, Bot page, another core, or another computer, park its surface on 1x1 and pause background presizing (SIGO-299, SIGO-462).
  const [stageElement, setStageElement] = useState<HTMLDivElement | null>(null);
  const stage = useCanvasStage(stageElement, windowRole !== "hidden");
  // Autonomous terminal runtime (ADR-0049 decision 1): every live terminal of this core's layout stays mounted from topology alone,
  // while only the shown Tab mounts DOM and adopts its panes' sessions.
  const appearance = useAppearance();
  const desktopBridge = useDesktopBridge();
  const runtimeScope = useRuntimeScope({
    stores,
    environmentId,
    coreId: core.coreId,
    client,
    stage,
    // Hidden layers keep their mounted sessions and retained remote mounts (ADR-0028, mount policy recents).
    spaces: layout.data?.value?.spaces ?? NO_SPACES,
    // The runtime shows only this Tab's sessions and keeps a relayed Environment's selected Space mounted.
    selection: { space: space?.id, tab: tab?.id, hidden: windowRole === "hidden" },
    recoveries: coreLink.recoveries + machineRecoveries,
    deps: {
      windowScene,
      desktopBridge,
      computerName: coreLink.computerName,
      fontSize: appearance.terminalFontSize,
      fontFamily: terminalFontFamily(appearance.terminalFont),
      coreLost: coreLink.lost || machineOffline,
      onConnectionEnd: coreLink.probeEnvironment ?? refreshTerminals,
    },
  });

  /** Set while React commits (layout effects): presentation then cannot flush synchronously and commits with the current render. */
  const committingRef = useRef(false);
  // When an external layout change removes the focused Pane, hand focus to the remaining focused Pane.
  // While a local layout change is in flight (splits arrange focus after their receipt) or a focus destination is already queued (pendingPaneFocusRef), let them take over first.
  usePaneFocusRecovery(
    stageElement,
    space && tab && { spaceId: space.id, tabId: tab.id },
    focusLayoutPane,
    () => submittingRef.current || !!pendingPaneFocusRef.current,
  );
  const pageVisible = usePageVisible();
  // Thin shell (ADR-0049 decision 1): only the shown Tab mounts DOM; terminals of every other Tab keep running in the runtime.
  // Hidden layers (another core or Computer in front) mount no Tab at all.
  const panels = space && tab && windowRole !== "hidden" ? [{ space, tab, visible: true }] : [];

  const remoteMounts = client.target.via === "relay";

  return {
    directory,
    computerActive,
    core,
    workbenchActive,
    spaceId,
    sidebarCollapsed,
    refreshTerminals,
    leading,
    filesToggle,
    notices,
    environmentId,
    windowRole,
    workbench,
    onThisComputer,
    openWorkbench,
    client,
    stores,
    windowScene,
    presented,
    setPresented,
    coreLink,
    machineOffline,
    machineRecoveries,
    layout,
    edit,
    submitMovePane,
    submitPaneRename,
    refreshLayout,
    movePaneUnsupported,
    cache,
    computers,
    inbox,
    selection,
    select,
    zoom,
    setZoom,
    lastZoomRef,
    zoomOwnsFocusRef,
    pendingPaneFocusRef,
    resolveFocusedPane,
    focusPane,
    paneViewers,
    setPaneViewers,
    creating,
    setCreating,
    ending,
    setEnding,
    creatingOpenerRef,
    submittingRef,
    spaces,
    shownSpaceId,
    space,
    spaceName,
    tab,
    pushAvailable,
    layoutUnavailable,
    layoutEditBlocked,
    disabled,
    editedIntent,
    showEditError,
    zoomable,
    expanded,
    focused,
    focusedNode,
    repository,
    checkoutPath,
    zoomBlocked,
    restoreLayoutFocus,
    focusLayoutPane,
    panes,
    stageElement,
    setStageElement,
    stage,
    appearance,
    desktopBridge,
    runtimeScope,
    committingRef,
    pageVisible,
    panels,
    remoteMounts,
  };
}

const NO_SPACES: readonly never[] = [];

export type WorkbenchScene = ReturnType<typeof useWorkbenchScene>;
