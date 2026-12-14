import { spaceName as resolveSpaceName } from "@sigo/layout/client";
import {
  findFilePane,
  layoutIds,
  nodeTerminals,
  type LayoutIntent,
  type LayoutNode,
  type MovePaneIntent,
  type MovePaneTarget,
  type TerminalLaunch,
  type WorktreeReceipt,
} from "@sigo/layout/contract";
import { useStore } from "@sigo/state/react";
import { tabLabel, type ControlHolder, type TerminalDirectory } from "@sigo/terminals/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { HTTPError } from "ky";
import {
  use,
  useEffect,
  useEffectEvent,
  useInsertionEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";

import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../ui/index.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { getCachedEnvironmentProjection } from "../environment/environment-projection.ts";
import {
  resolveProjectedTerminal,
  useEnvironmentTabLabels,
  useEnvironmentTerminal,
} from "../environment/environment-terminal-store.ts";
import { useLocalCore } from "../environment/use-local-environment.ts";
import { useProvideOpenFilePane } from "../files/file-pane-requests.ts";
import { useComputerInbox } from "../inbox/inbox-api.ts";
import { locateTerminal } from "../inbox/use-inbox-navigation.ts";
import { useAppearance } from "../settings/appearance.ts";
import { settingsLink } from "../settings/settings-links.ts";
import { terminalFontFamily } from "../settings/terminal-appearance.ts";
import { afterPaint } from "./after-paint.ts";
import { tabKey } from "./canvas-stage.ts";
import { rememberedWorktreeTab, rememberWorktreeVisit } from "./compact-worktree.ts";
import { useComputers } from "./computers.ts";
import { useCoreLink } from "./core-link.ts";
import { useCreateSpaceAction } from "./create-space.ts";
import { EmptyWorkArea } from "./empty-work-area.tsx";
import { captureFocus, returnFocus } from "./focus-return.ts";
import { clearFocusedRoot, publishFocusedRoot, type FocusedRootTarget } from "./focused-root.ts";
import { focusedTerminalCwd, publishFocusedTerminal } from "./focused-terminal.ts";
import {
  directCreateErrorMessage,
  EndTargetChanged,
  LayoutPreviewChanged,
  layoutQuery,
  LayoutWriteOutcomeUnknown,
  useLayout,
  useLayoutPushAvailable,
  useMovePaneUnsupported,
} from "./layout-api.ts";
import { layoutReadable, showsLayoutError } from "./layout-status.ts";
import { containsPane, findPane, focusedDivider } from "./layout-tree.tsx";
import {
  isMachineTargetOffline,
  machineTargetBannerText,
  useMachineTargetRecovery,
} from "./machine-target-status.ts";
import { dialogComputers } from "./new-terminal.ts";
import { NewTerminalDialog, type CreatedTerminal } from "./new-terminal.tsx";
import { usePaneFocusRecovery } from "./pane-focus-recovery.ts";
import { PaneInbox, PaneInboxContext } from "./pane-inbox.ts";
import { awaitTabRedraw } from "./pane-presize.ts";
import {
  cancelPaneNavigation,
  pausePaneInput,
  requestPaneFocus,
  useProvideSplitBeside,
} from "./pane-requests.ts";
import { paneEntry } from "./pane-status.ts";
import { sceneTiming } from "./scene-timing.ts";
import { ScratchEntrySlot } from "./scratch/scratch-entry.tsx";
import { useScratchFocused } from "./scratch/scratch-focus.ts";
import { useShortcut } from "./shortcuts.ts";
import { paneTerminals, tabAgent, tabStatus } from "./tab-status.ts";
import { RuntimeScopeContext, useRuntimeScope } from "./terminal-runtime/use-terminal-runtime.ts";
import { useCanvasStage } from "./use-canvas-stage.ts";
import { useOpenScene } from "./use-open-scene.ts";
import { movePaneTransitionOptions } from "./use-pane-drag.ts";
import { awaitRemoteTab } from "./use-remote-mounts.ts";
import { viewerNames } from "./viewer-presence.ts";
import {
  focusWhenReady,
  WindowSceneRole,
  useWindowScene,
  type WindowWorkbenchTarget,
} from "./window-scene.ts";
import { useWorkbenchAdjustment } from "./workbench-adjustment.tsx";
import { useComputerClient, useWorkbench } from "./workbench-context.ts";
import { visiblePanel, WorkbenchNavigation } from "./workbench-navigation-actions.tsx";
import { useWorkbenchPosition, workbenchPosition } from "./workbench-position.ts";
import type { PresentResult } from "./workbench-selection.ts";
import { WorkbenchTabStatus } from "./workbench-status.tsx";
import { useWorkbenchStores } from "./workbench-stores.tsx";
import {
  PaneActions,
  paneIds,
  WorkbenchTabPanel,
  type PaneActionHandlers,
} from "./workbench-tab-panel.tsx";
import { WorkbenchTabBar } from "./workbench-tabs.tsx";

// Workbench Tab bar and Pane area (MainCards board main region, roadmap track G). The active core is determined by the Space selected in the sidebar;
// the selected Tab, focused Pane, and expanded Pane are local view state kept in this layer, shared by the Tab bar, Panes, and shortcuts without writing to layout.

type Core = TerminalDirectory["cores"][number];
type TabSelection = { spaceId: string; tabId?: string };

function directCreateKind(intent: LayoutIntent | undefined): "split" | "tab" | undefined {
  if (intent?.kind !== "create-terminal") return undefined;
  if (intent.placement.kind === "split-current-directory") return "split";
  if (intent.placement.kind === "tab-current-directory") return "tab";
  return undefined;
}

export function WorkbenchArea({
  directory,
  computerActive,
  selectedSpace,
  sidebarCollapsed = false,
  refreshTerminals,
  leading,
  filesToggle,
  notices,
}: {
  directory: TerminalDirectory;
  computerActive: boolean;
  /** Space selected in sidebar Spaces (the `space` URL param); defaults to the first Space of the first core. */
  selectedSpace: { coreId: string; spaceId: string } | undefined;
  /** Whether the sidebar is collapsed; shows the Space tile and name in the tab bar when true (decision 0055). */
  sidebarCollapsed?: boolean;
  refreshTerminals: () => void;
  /** Control at the far left of the Tab bar (expand button when sidebar is collapsed). */
  leading: ReactNode;
  /** Optional Files rail toggle button at the far right of the Tab bar while the rail is closed. */
  filesToggle?: ReactNode;
  /** Notices above the Pane area (connection errors, new device, etc.). */
  notices: ReactNode;
}) {
  const { environmentId } = directory;
  const { local } = useWorkbench();
  const navigate = useNavigate();
  const localCoreQuery = useLocalCore();
  const role = use(WindowSceneRole);
  const { selection } = useWindowScene();
  // Which core of this Computer is presented in place (selection store); falls back to URL. Subscribes only to core so switching Spaces or Tabs does not re-render here.
  const chosenCore = useStore(selection.store, ({ choice }) => {
    return choice?.environmentId === environmentId ? choice.coreId : undefined;
  });
  const shown =
    directory.cores.find(({ coreId }) => coreId === (chosenCore ?? selectedSpace?.coreId)) ??
    directory.cores[0];
  if (!shown)
    return (
      <WorkbenchAreaFrame
        tabs={null}
        leading={leading}
        trailing={
          <>
            <WorkbenchTabStatus directory={directory} />
            {filesToggle}
            <ScratchEntrySlot />
          </>
        }
        notices={notices}
      >
        {local ? (
          <EmptyWorkArea
            kind="noCore"
            primaryDisabled={localCoreQuery.isFetching}
            onPrimary={() => {
              refreshTerminals();
              void localCoreQuery.refetch();
            }}
            onSecondary={() => void navigate(settingsLink("general"))}
          />
        ) : (
          <p className="workbench-empty">No core on this computer yet.</p>
        )}
      </WorkbenchAreaFrame>
    );
  // Keep terminals for all local cores mounted (ADR-0028): one layer per core stacked in the same main grid cell, showing only the selected layer; switching cores presents in place.
  return directory.cores.map((core) => {
    const front = core.coreId === shown.coreId;
    return (
      <WorkbenchLayer key={JSON.stringify([environmentId, core.coreId])} hidden={!front}>
        <WindowSceneRole value={front ? role : "hidden"}>
          <CoreWorkbenchArea
            directory={directory}
            computerActive={computerActive}
            core={core}
            workbenchActive={role === "active"}
            spaceId={selectedSpace?.coreId === core.coreId ? selectedSpace.spaceId : undefined}
            sidebarCollapsed={sidebarCollapsed}
            refreshTerminals={refreshTerminals}
            leading={front ? leading : null}
            filesToggle={front ? filesToggle : null}
            notices={front ? notices : null}
          />
        </WindowSceneRole>
      </WorkbenchLayer>
    );
  });
}

/** A mounted layer in the main area: lays out normally in the background, just clipped, inert to input, and skipped by screen readers. */
export function WorkbenchLayer({
  hidden,
  connectionNotice,
  dimPanes,
  children,
}: {
  hidden: boolean;
  connectionNotice?: "grace" | "reconnecting" | "warning" | undefined;
  dimPanes?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className="workbench-layer"
      data-layer-hidden={hidden || undefined}
      data-connection-notice={connectionNotice}
      data-dim-panes={dimPanes || undefined}
      inert={hidden}
      aria-hidden={hidden || undefined}
    >
      {children}
    </div>
  );
}

/** Two main-area sections -- Tab bar and Pane area -- placed in the workbench shell grid areas. */
function WorkbenchAreaFrame({
  panes,
  tabs,
  leading,
  trailing,
  notices,
  children,
}: {
  panes?: RefObject<HTMLDivElement | null>;
  tabs: ReactNode;
  leading: ReactNode;
  /** On-demand conditional indicators at the right end of the Tab bar (decision 0063). */
  trailing: ReactNode;
  notices: ReactNode;
  children: ReactNode;
}) {
  const { host } = useWorkbench();
  return (
    <>
      <section className="workbench-tabs" aria-label="Tab bar">
        {leading}
        {tabs}
        <div className="workbench-tabs-fill" />
        {trailing}
      </section>
      <div className="workbench-panes" ref={panes} data-web={!host || undefined}>
        {notices}
        {children}
      </div>
    </>
  );
}

function CoreWorkbenchArea({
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
}: {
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
}) {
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
    return choice?.environmentId === environmentId && choice.coreId === core.coreId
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
  const lastZoom = useRef(zoom);
  const zoomOwnsFocus = useRef(false);
  const pendingPaneFocus = useRef<
    | {
        spaceId: string;
        tabId: string;
        paneId: string;
        opener: HTMLElement | null;
        input?: true;
      }
    | undefined
  >(undefined);
  const [focusedPane, focusPane] = useState<string>();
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
  const creatingOpener = useRef<HTMLElement | null>(null);
  const submitting = useRef(false);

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
  // When no Pane has been clicked yet, focus falls on the first Pane.
  const focused =
    tab &&
    (expanded ??
      (focusedPane && containsPane(tab.root, focusedPane) ? focusedPane : firstPane(tab.root)));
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
    const previous = lastZoom.current;
    lastZoom.current = zoom;
    if (!zoom) {
      if (previous && zoomOwnsFocus.current && !pendingPaneFocus.current)
        restoreLayoutFocus(previous);
      zoomOwnsFocus.current = false;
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
    zoomOwnsFocus.current = owns(document.activeElement);
    function changeFocus(event: Event) {
      zoomOwnsFocus.current = event.target instanceof Element && owns(event.target);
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
    spaces: (computerActive && layout.data?.value?.spaces) || NO_SPACES,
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
  const committing = useRef(false);
  // When an external layout change removes the focused Pane, hand focus to the remaining focused Pane.
  // While a local layout change is in flight (splits arrange focus after their receipt) or a focus destination is already queued (pendingPaneFocus), let them take over first.
  usePaneFocusRecovery(
    stageElement,
    space && tab && { spaceId: space.id, tabId: tab.id },
    focusLayoutPane,
    () => submitting.current || !!pendingPaneFocus.current,
  );
  const pageVisible = usePageVisible();
  // Thin shell (ADR-0049 decision 1): only the shown Tab mounts DOM; terminals of every other Tab keep running in the runtime.
  // Hidden layers (another core or Computer in front) mount no Tab at all.
  const panels = space && tab && windowRole !== "hidden" ? [{ space, tab, visible: true }] : [];
  // In-place presentation (SIGO-290): window handoff open() calls synchronously here from the handler -- writes selection state and commands the canvas to switch scenes,
  // with React re-rendering on selection and URL updates following behind. All local cores and visited Computers stay mounted (ADR-0028), with every workbench registered;
  // when this layer is in the background, writing selection state lets the window bring it to the foreground.
  // The runtime keeps the selected Space of a relayed Environment mounted (useRuntimeScope `selection`).
  const remoteMounts = client.target.via === "relay";
  /** Wait has settled (remote first screen arrived, or local terminal finished redrawing at the new size / hit timeout, SIGO-299) and we are switching on this frame: do not wait again. */
  const waitSettled = useRef(false);
  const presentFocus = useRef<
    { spaceId: string; tabId: string | undefined; focus: "output" | undefined } | undefined
  >(undefined);
  const presentTarget = useEffectEvent(
    (
      target: WindowWorkbenchTarget,
      focus: "output" | undefined,
      signal: AbortSignal,
    ): PresentResult => {
      if (target.environmentId !== environmentId || target.coreId !== core.coreId) return "pending";
      if (
        layoutUnavailable ||
        coreLink.lost ||
        (core.machine && core.machine.state !== "connected")
      )
        return { failure: "Workbench connection lost. Reconnect and try again." };
      if (!layout.data) return "pending";
      // Layout cache is already newer than this render frame (written synchronously when creating a Space or terminal): wait for re-render and try again via offer.
      const cached = cache.getQueryData(layoutQuery(client, core.coreId).queryKey);
      const gone =
        cached && cached !== layout.data
          ? ("pending" as const)
          : { failure: "Target Space, tab, or pane was removed. Please try again." };
      const nextSpace = spaces.find(({ id }) => id === target.spaceId);
      if (!nextSpace) return gone;
      const nextTab = target.tabId
        ? nextSpace.tabs.find(({ id }) => id === target.tabId)
        : nextSpace.id === space?.id
          ? tab
          : spaceEntryTab(nextSpace, selection.remembered);
      if (target.tabId && !nextTab) return gone;
      if (target.paneId && !(nextTab && containsPane(nextTab.root, target.paneId))) return gone;
      // Once ready, resume the original window handoff intent (now ready, so in-place presentation switches on this frame and preserves caller callbacks such as Inbox read-on-open).
      const openWhenReady = () => {
        waitSettled.current = true;
        try {
          windowScene.resume(environmentId, core.coreId);
        } finally {
          waitSettled.current = false;
        }
      };
      // While waiting, keep screen, selection, and URL on the current scene (switching Tabs within the same Space would switch Tab selection as soon as URL changes), then switch together once ready.
      const waitStage = stage;
      // Focused Pane of the new scene (matching render-time selection): Inbox rows highlight against it on this frame, and it is the
      // one Pane whose keyboard focus claims the grid (the switch is user attention only for it).
      const nextPane =
        nextTab &&
        (target.paneId ??
          (focusedPane && containsPane(nextTab.root, focusedPane)
            ? focusedPane
            : firstPane(nextTab.root)));
      // Remote Computer (SIGO-293): if any terminal in the target Tab lacks its first screen, mount ahead while keeping the old screen in main, then switch on the frame the first screen arrives.
      if (
        remoteMounts &&
        !waitSettled.current &&
        awaitRemoteTab(stores, environmentId, core.coreId, nextTab?.root, openWhenReady, signal)
      )
        return "waiting";
      // Local Computer (SIGO-299 fallback): when a terminal in the target Tab does not yet have the Pane's PTY size (reclaimed by another client or just mounted before reservation),
      // resize to the Pane's size first while keeping main and sidebar on the old screen, then switch on the frame redraw completes (<= 150 ms) so main updates only once.
      if (
        !remoteMounts &&
        !waitSettled.current &&
        workbenchActive &&
        waitStage &&
        nextTab &&
        (windowRole !== "active" || nextSpace.id !== space?.id || nextTab.id !== tab?.id) &&
        awaitTabRedraw(
          stores,
          (signal) => waitStage.prepare(tabKey(nextSpace.id, nextTab.id), signal, nextPane),
          openWhenReady,
        )
      )
        return "holding";
      const nextNode = nextTab && nextPane ? findPane(nextTab.root, nextPane) : undefined;
      // Commit synchronously inside the input handler (ADR-0049 decision 1): only the shown Tab has DOM, so the target Tab's thin cards
      // mount and adopt their runtime sessions in this task, and the stage draws the complete new scene before the next frame;
      // sidebar, Tab bar, canvas, and keyboard focus land on the same display frame.
      const commit = () => {
        windowScene.selection.choose({
          environmentId,
          coreId: core.coreId,
          spaceId: nextSpace.id,
          tabId: nextTab?.id,
          terminal: nextNode?.type === "block" ? nextNode.content?.terminal : undefined,
        });
        setPresented(nextSpace.id);
        if (nextTab) select({ spaceId: nextSpace.id, tabId: nextTab.id });
        if (!!target.paneId || nextSpace.id !== space?.id || nextTab?.id !== tab?.id)
          setZoom(undefined);
        if (target.paneId) focusPane(target.paneId);
      };
      // Queue the focus handoff before committing: the synchronous commit runs the layout effect that consumes it.
      presentFocus.current = { spaceId: nextSpace.id, tabId: nextTab?.id, focus };
      if (committing.current) commit();
      else flushSync(commit);
      stage?.present(nextTab ? tabKey(nextSpace.id, nextTab.id) : undefined);
      return { ...target, ...(nextTab && { tabId: nextTab.id }) };
    },
  );
  useLayoutEffect(
    () =>
      windowScene.selection.register(environmentId, core.coreId, (target, focus, signal) =>
        presentTarget(target, focus, signal),
      ),
    [environmentId, core.coreId, windowScene],
  );
  // Pending open intent for this workbench (just mounted, layout just loaded, or connection recovered): try again.
  const presentable = !!layout.data && !layoutUnavailable && !coreLink.lost;
  useLayoutEffect(() => {
    committing.current = true;
    try {
      windowScene.offer(environmentId, core.coreId);
    } finally {
      committing.current = false;
    }
  }, [windowScene, environmentId, core.coreId, presentable, layout.data]);
  // URL changed outside in-place presentation (redirect, back/forward landing elsewhere): yield selection to the URL when this workbench is active.
  const routedSpace = useRef(spaceId);
  useLayoutEffect(() => {
    if (routedSpace.current === spaceId) return;
    routedSpace.current = spaceId;
    const choice = windowScene.selection.choice();
    // Clearing selection restores `presented` to the URL via the subscription above.
    if (
      choice?.environmentId === environmentId &&
      choice.coreId === core.coreId &&
      spaceId !== undefined &&
      presented !== spaceId &&
      !windowScene.selection.navigating
    )
      windowScene.selection.clear();
  }, [spaceId, presented, windowScene, environmentId, core.coreId]);
  // Hand focus to the new scene's focused Pane after in-place presentation (consistent with post-handoff publish).
  useLayoutEffect(() => {
    const wanted = presentFocus.current;
    if (!wanted || wanted.spaceId !== space?.id || wanted.tabId !== tab?.id) return;
    presentFocus.current = undefined;
    if (!tab) return;
    const spaceKey = space.id;
    const tabKeyId = tab.id;
    // Switch timestamps for test builds: new scene commits on this frame (published / live) and becomes interactive after paint (interactive).
    const committed = document.querySelector(
      `.workbench-tree[data-scene-space="${CSS.escape(spaceKey)}"][data-scene-tab="${CSS.escape(tabKeyId)}"]`,
    );
    sceneTiming(committed, "published");
    sceneTiming(committed, "live");
    afterPaint(() => sceneTiming(committed, "interactive"));
    focusWhenReady(() => visiblePanel(spaceKey, tabKeyId), wanted.focus);
  });
  useLayoutEffect(() => {
    if (windowRole === "active") cancelPaneNavigation(stores, focused);
  }, [focused, windowRole, stores]);

  function submit(
    intent: LayoutIntent,
    onApplied?: (created?: { tabId?: string; paneId?: string; focusedPaneId?: string }) => void,
    previewVersion?: number,
    onRejected?: () => void,
  ) {
    if (
      !layout.data ||
      disabled ||
      submitting.current ||
      (previewVersion !== undefined && previewVersion !== layout.data.version)
    )
      return false;
    const directKind = directCreateKind(intent);
    submitting.current = true;
    edit.mutate(
      {
        version: layout.data.version,
        intent,
        ...(previewVersion !== undefined && { preview: true }),
      },
      {
        onSuccess: ({ obsolete, createdTabId, createdPaneId, focusedPaneId }) => {
          if (obsolete) {
            onRejected?.();
            if (directKind === "split") toast.error("The pane to split changed. Please try again.");
            else if (directKind === "tab") toast.error("Target Space is no longer available.");
            else if (previewVersion !== undefined)
              toast.error("Layout target is no longer there. Start the adjustment again.");
            return;
          }
          onApplied?.({
            ...(createdTabId && { tabId: createdTabId }),
            ...(createdPaneId && { paneId: createdPaneId }),
            ...(focusedPaneId && { focusedPaneId }),
          });
        },
        onError: (error) => {
          onRejected?.();
          if (directKind) {
            const failure = directCreateErrorMessage(directKind, error);
            toast.error(failure.message);
            if (failure.outcomeUnknown) {
              refreshTerminals();
              refreshLayout();
            }
            return;
          }
          if (previewVersion === undefined) return;
          if (error instanceof LayoutPreviewChanged) toast.error(error.message);
          else if (error instanceof LayoutWriteOutcomeUnknown) {
            toast.error(
              "Could not confirm whether the layout was saved. Check the current layout first.",
            );
            refreshLayout();
          } else if (error instanceof HTTPError && error.response.status === 400)
            toast.error("Layout change was invalid and not saved.", {
              description: "Start the adjustment again.",
            });
          else
            toast.error(
              "Could not confirm whether the layout was saved. Check the current layout.",
              {
                description: "Start the adjustment again.",
              },
            );
        },
        onSettled: () => {
          submitting.current = false;
        },
      },
    );
  }

  const canSplit = !disabled && focusedNode?.type === "block";

  function reportViewers(paneId: string, viewers: readonly ControlHolder[]) {
    setPaneViewers((current) => {
      if (JSON.stringify(current[paneId] ?? []) === JSON.stringify(viewers)) return current;
      const next = { ...current };
      if (viewers.length) next[paneId] = viewers;
      else delete next[paneId];
      return next;
    });
  }
  const viewers = tab
    ? viewerNames(
        paneIds(tab.root).map((id) => paneViewers[id] ?? []),
        onThisComputer,
      )
    : [];

  // When layout references a terminal not yet in the directory (just created by another device), re-fetch the directory so the Pane can connect to it.
  const unknownTerminals = (tab ? paneTerminals(tab.root) : [])
    .filter((address) => !core.terminals.some((terminal) => terminal.address === address))
    .join(" ");
  const refreshDirectory = useEffectEvent(refreshTerminals);
  useEffect(() => {
    if (unknownTerminals && !machineOffline) refreshDirectory();
  }, [unknownTerminals, machineOffline]);

  /** Cancel creation: restore focus to the opener element; if gone (e.g. opened from Cmd+K), return focus to the focused Pane's terminal. */
  function cancelCreating() {
    setCreating(false);
    const fallback = focused;
    returnFocus(
      creatingOpener.current,
      () =>
        fallback &&
        tab &&
        space &&
        requestPaneFocus(stores, {
          environmentId,
          coreId: core.coreId,
          spaceId: space.id,
          tabId: tab.id,
          paneId: fallback,
        }),
    );
    creatingOpener.current = null;
  }

  /** Split a Pane directly, opening a login shell in the same directory; defaults to the focused Pane. */
  function split(direction: "right" | "down", targetPaneId = focused): void | false {
    if (!canSplit || !space || !tab || !targetPaneId) return false;
    const targetNode = findPane(tab.root, targetPaneId);
    const opener = captureFocus();
    const id = crypto.randomUUID();
    return submit(
      {
        kind: "create-terminal",
        id,
        placement: {
          kind: "split-current-directory",
          spaceId: space.id,
          tabId: tab.id,
          paneId: targetPaneId,
          direction,
          terminal: targetNode?.content?.terminal ?? null,
        },
        run: { kind: "shell" },
        worktree: null,
      },
      (created) => {
        const paneId = created?.paneId ?? layoutIds({ id }).paneId;
        const current = workbenchPosition(stores);
        const active = captureFocus();
        if (
          (active && active !== opener) ||
          current?.environmentId !== environmentId ||
          current.coreId !== core.coreId ||
          current.spaceId !== space.id ||
          current.tabId !== tab.id ||
          current.paneId !== targetPaneId
        )
          return;
        pendingPaneFocus.current = {
          spaceId: space.id,
          tabId: tab.id,
          paneId,
          opener,
          input: true,
        };
        focusPane(paneId);
        setZoom(undefined);
      },
    );
  }

  // Pinning a file from the Files rail or Peek overlay: focuses an existing File pane for that path in the active Tab,
  // or opens a new File pane beside the target/focused pane via `open-file-pane` CAS write (ADR-0039, SIGO-432).
  useProvideOpenFilePane(
    windowRole === "active" && canSplit && space && tab && focused
      ? { environmentId, coreId: core.coreId }
      : undefined,
    async (absolutePath, options) => {
      if (!space || !tab || !focused) return false;
      const existing = findFilePane(tab.root, absolutePath);
      if (existing) {
        focusPane(existing.id);
        setZoom(undefined);
        queueMicrotask(() => {
          const anchor = visiblePanel(space.id, tab.id)?.querySelector<HTMLElement>(
            `[data-layout-pane="${CSS.escape(existing.id)}"]`,
          );
          anchor?.focus({ preventScroll: true });
        });
        return true;
      }
      const targetPaneId =
        options?.targetPaneId && containsPane(tab.root, options.targetPaneId)
          ? options.targetPaneId
          : focused;
      const direction = options?.direction ?? "right";
      const id = crypto.randomUUID();
      const expectedPaneId = layoutIds({ id }).paneId;
      return new Promise<boolean>((resolve) => {
        const started = submit(
          {
            kind: "open-file-pane",
            id,
            spaceId: space.id,
            tabId: tab.id,
            paneId: targetPaneId,
            direction,
            path: absolutePath,
          },
          (result) => {
            const nextPaneId = result?.focusedPaneId ?? result?.paneId ?? expectedPaneId;
            focusPane(nextPaneId);
            setZoom(undefined);
            pendingPaneFocus.current = {
              spaceId: space.id,
              tabId: tab.id,
              paneId: nextPaneId,
              opener: captureFocus(),
            };
            resolve(true);
          },
          undefined,
          () => resolve(false),
        );
        if (started === false) resolve(false);
      });
    },
  );

  // Opening an existing terminal beside the focused pane from the palette or Peek.
  useProvideSplitBeside(
    windowRole === "active" && canSplit && space && tab && focused
      ? { environmentId, coreId: core.coreId, paneId: focused }
      : undefined,
    (address, pin) => {
      if (!space || !tab || !focused || !layout.data) return false;
      if (pin && locateTerminal(layout.data.value, address, workbenchPosition(stores))) {
        pin.onExisting();
        return true;
      }
      const id = crypto.randomUUID();
      const { paneId } = layoutIds({ id });
      return (
        submit(
          {
            kind: "split-pane",
            id,
            spaceId: space.id,
            tabId: tab.id,
            paneId: focused,
            terminal: address,
            direction: pin?.direction ?? "right",
          },
          () => {
            focusPane(paneId);
            setZoom(undefined);
            requestPaneFocus(stores, {
              environmentId,
              coreId: core.coreId,
              spaceId: space.id,
              tabId: tab.id,
              paneId,
            });
            pin?.onPinned(paneId);
          },
          // A concurrent layout change may already have opened this terminal. Let the user see the new layout before retrying.
          pin && layout.data.version,
          pin?.onRejected,
        ) !== false
      );
    },
  );

  /** New terminal created: inside the same core, select its Tab and Pane directly; across Spaces or Computers, switch to that workbench. */
  function created({
    environmentId: computer,
    coreId,
    spaceId: target,
    tabId,
    paneId,
  }: CreatedTerminal) {
    setCreating(false);
    creatingOpener.current = null;
    if (computer === environmentId) refreshTerminals();
    openWorkbench({
      kind: "workbench",
      environmentId: computer,
      coreId,
      spaceId: target,
      ...(tabId && { tabId }),
      paneId,
    });
  }

  /** Close Pane (keep running, SIGO-197): remove from layout and clear shared label; the terminal stays owned by core and reachable by other clients. */
  function close(paneId: string) {
    if (!space || !tab || findPane(tab.root, paneId)?.type !== "block") return false;
    return submit({
      kind: "close-pane",
      spaceId: space.id,
      tabId: tab.id,
      paneId,
      disposition: "keep",
    });
  }

  /** End terminal (Herdr App's pane.close): remove from layout first, then ask Environment to end the process. */
  function endTerminal(paneId: string) {
    const node = tab && findPane(tab.root, paneId);
    const address = node?.type === "block" ? node.content?.terminal : undefined;
    if (!disabled && space && tab && address)
      setEnding({ spaceId: space.id, tabId: tab.id, paneId, address });
  }

  const endingNode = ending && tab && findPane(tab.root, ending.paneId);
  const canConfirmEnd =
    !disabled &&
    !!ending &&
    space?.id === ending.spaceId &&
    tab?.id === ending.tabId &&
    endingNode?.type === "block" &&
    endingNode.content?.terminal === ending.address;
  function confirmEnd() {
    if (!ending || !canConfirmEnd) return;
    if (
      submit({
        kind: "close-pane",
        spaceId: ending.spaceId,
        tabId: ending.tabId,
        paneId: ending.paneId,
        disposition: "end",
      }) !== false
    )
      setEnding(undefined);
  }

  const spaceTarget = space && JSON.stringify([environmentId, core.coreId, space.id]);
  const paneTarget = tab && JSON.stringify([spaceTarget, tab.id, focused]);
  const createBlocked = space ? layoutEditBlocked : "No active Space";
  const createSpace = useCreateSpaceAction();
  /** Create the first Space, Tab, and login shell from the empty work area (`No terminals yet`). */
  function createFirstTerminal() {
    if (disabled) return;
    createSpace.create(
      { client, environmentId, coreId: core.coreId, cwd: undefined },
      { onCreated: refreshTerminals },
    );
  }
  function captureCreationOrigin() {
    const origin = workbenchPosition(stores);
    const scene = windowScene.snapshot();
    const opener = captureFocus();
    return () => {
      const active = captureFocus();
      return (
        workbenchPosition(stores) === origin &&
        windowScene.snapshot() === scene &&
        (!active || active === opener)
      );
    };
  }
  function createNewSpace() {
    if (createBlocked || submitting.current) return false;
    return createSpace.create(
      {
        client,
        environmentId,
        coreId: core.coreId,
        cwd: focusedTerminalCwd(stores, environmentId, core.coreId),
      },
      { label: "Space", onCreated: refreshTerminals, shouldOpen: captureCreationOrigin() },
    );
  }
  function enterWorktreeSpace({ spaceId, snapshot }: WorktreeReceipt) {
    refreshTerminals();
    const position = workbenchPosition(stores);
    if (
      position?.environmentId === environmentId &&
      position.coreId === core.coreId &&
      position.spaceId === spaceId
    ) {
      focusLayoutPane(false);
      return;
    }
    const latest = cache.getQueryData(layoutQuery(client, core.coreId).queryKey) ?? snapshot;
    const target = latest.value?.spaces.find(({ id }) => id === spaceId);
    if (!target) return;
    const remembered = rememberedWorktreeTab({ environmentId, coreId: core.coreId, spaceId });
    const targetTab = target.tabs.find(({ id }) => id === remembered) ?? target.tabs[0];
    openWorkbench(
      {
        kind: "workbench",
        environmentId,
        coreId: core.coreId,
        spaceId,
        ...(targetTab && { tabId: targetTab.id }),
      },
      undefined,
      "output",
    );
  }
  const sourceTerminal =
    focusedNode?.type === "block" ? (focusedNode.content?.terminal ?? null) : null;
  /** Create a Tab in the focused terminal's directory, falling back to the Space checkout/folder, then home. */
  function createTab(run: TerminalLaunch): void | false {
    if (createBlocked || !space || submitting.current || createSpace.isPending) return false;
    const shouldOpen = captureCreationOrigin();
    const id = crypto.randomUUID();
    return submit(
      {
        kind: "create-terminal",
        id,
        placement: {
          kind: "tab-current-directory",
          spaceId: space.id,
          terminal: sourceTerminal,
        },
        run,
        worktree: null,
      },
      (created) => {
        refreshTerminals();
        const ids = layoutIds({ id });
        const tabId = created?.tabId ?? ids.tabId;
        const paneId = created?.paneId ?? ids.paneId;
        if (!shouldOpen()) return;
        openWorkbench({
          kind: "workbench",
          environmentId,
          coreId: core.coreId,
          spaceId: space.id,
          tabId,
          paneId,
        });
      },
    );
  }
  function createNewTab(): void | false {
    return createTab({ kind: "shell" });
  }
  function openNewTerminal() {
    if (createBlocked || submitting.current) return false;
    creatingOpener.current = captureFocus();
    setCreating(true);
  }
  const spaceActionTarget = {
    available: !createBlocked,
    ...(spaceTarget && { target: spaceTarget }),
    ...(spaceName && { targetLabel: spaceName }),
    ...(createBlocked && { unavailableReason: createBlocked }),
  };
  useShortcut("new-tab", createNewTab, {
    ...spaceActionTarget,
    available: !createBlocked && !createSpace.isPending,
    ...(createSpace.isPending && { unavailableReason: "Creating Space" }),
  });
  useShortcut("new-terminal", openNewTerminal, spaceActionTarget);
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

  function navigateTab(tabId: string) {
    if (!space) return false;
    const target = space.tabs.find(({ id }) => id === tabId);
    if (!target || tabId === tab?.id) return false;
    const [paneId] = paneIds(target.root);
    if (paneId) {
      pendingPaneFocus.current = { spaceId: space.id, tabId, paneId, opener: captureFocus() };
      focusPane(paneId);
    }
    selectTab(tabId, "output");
  }

  useLayoutEffect(() => {
    const request = pendingPaneFocus.current;
    if (!request) return;
    pendingPaneFocus.current = undefined;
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
  }, [environmentId, core.coreId, space?.id, tab?.id, focused, stores]);

  /** After closing the selected Tab, select the Tab to its right (or left if none), matching browser tabs. */
  function closeTab(tabId: string, inSpace = space, current = tab?.id) {
    if (!inSpace) return;
    const index = inSpace.tabs.findIndex(({ id }) => id === tabId);
    const neighbour = inSpace.tabs[index + 1] ?? inSpace.tabs[index - 1];
    submit({ kind: "close-tab", spaceId: inSpace.id, tabId, disposition: "keep" }, () => {
      if (tabId === current && neighbour) selectTab(neighbour.id, undefined, inSpace, current);
    });
  }

  // Tab names match herdr-app: use explicit name if set, otherwise follow the primary Pane's agent title or program name (tabLabel).
  const zoomedTabId = expanded ? tab?.id : undefined;
  const spaceTabDescriptors = (space?.tabs ?? []).map(({ id, name, root }) => ({
    id,
    name,
    panes: nodeTerminals(root),
  }));
  const liveTabLabels = useEnvironmentTabLabels(
    client,
    core.coreId,
    spaceTabDescriptors,
    zoomedTabId,
  );
  const hasLiveProjection = getCachedEnvironmentProjection(client) !== undefined;
  const namedTabs = (space?.tabs ?? []).map(({ id, name, root }, index) => ({
    id,
    name: hasLiveProjection
      ? (liveTabLabels[index] ??
        tabLabel({ name, panes: nodeTerminals(root) }, core.terminals, id === zoomedTabId))
      : tabLabel({ name, panes: nodeTerminals(root) }, core.terminals, id === zoomedTabId),
    storedName: name ?? "",
    status: tabStatus(root, { environmentId, coreId: core.coreId }, inbox?.entries ?? []),
    agent: tabAgent(root, { environmentId, coreId: core.coreId }, inbox?.entries ?? []),
  }));
  const adjustmentBlocked = disabled || zoomBlocked || creating || !!ending;
  const adjustment = useWorkbenchAdjustment({
    spaceId: space?.id,
    tab,
    focused,
    version: layout.data?.version,
    blocked: adjustmentBlocked,
    measure: (target) =>
      stage && space && tab
        ? stage.measureDivider(tabKey(space.id, tab.id), target.splitId, target.index)
        : undefined,
    submit: (intent, version) =>
      (intent.kind === "move-tab"
        ? moveTab(intent.tabId, intent.index, version)
        : submit(intent, undefined, version)) !== false,
  });
  function moveTab(tabId: string, index: number, previewVersion?: number) {
    if (!space || !tab) return false;
    // The shown Tab is already pinned at render, so reordering keeps it selected.
    return (
      submit({ kind: "move-tab", spaceId: space.id, tabId, index }, undefined, previewVersion) !==
      false
    );
  }
  function movePane(spaceId: string, tabId: string, paneId: string, target: MovePaneTarget) {
    if (!layout.data || disabled || movePaneUnsupported || submitting.current) return;
    submitting.current = true;
    const intent: MovePaneIntent = {
      kind: "move-pane",
      id: crypto.randomUUID(),
      spaceId,
      tabId,
      paneId,
      target,
    };
    const key = tabKey(spaceId, tabId);
    void submitMovePane(intent, movePaneTransitionOptions(stage, key))
      .then((outcome) => {
        if (outcome.kind === "obsolete") {
          toast.info("Layout was changed on another device");
        } else if (outcome.kind === "unsupported") {
          if (outcome.firstNotice) {
            toast.info("Update Sigo on this computer to rearrange panes");
          }
        } else if (outcome.kind === "error") {
          toast.error("Could not move pane");
        }
      })
      .finally(() => {
        submitting.current = false;
      });
  }
  const moveBlocked = adjustmentBlocked || !tab || namedTabs.length < 2;
  const divider = tab && focused && !expanded ? focusedDivider(tab.root, focused) : undefined;
  useShortcut("move-tab", () => (tab && adjustment.move(tab.id, namedTabs) ? undefined : false), {
    available: !moveBlocked,
    target: JSON.stringify([spaceTarget, tab?.id, layout.data?.version]),
    ...(moveBlocked && { unavailableReason: "No movable tab in current layout" }),
  });
  useShortcut("resize-split", () => (divider && adjustment.resize(divider) ? undefined : false), {
    available: !adjustmentBlocked && !!divider,
    target: JSON.stringify([paneTarget, divider, layout.data?.version]),
    ...((adjustmentBlocked || !divider) && {
      unavailableReason: "No resizable divider for current pane",
    }),
  });
  const tabBar = space && spaceName && spaceTarget && (
    <WorkbenchTabBar
      key={spaceTarget}
      space={{
        name: spaceName,
        target: { environmentId, coreId: core.coreId, spaceId: space.id },
      }}
      showSpace={sidebarCollapsed}
      tabs={namedTabs}
      selectedTabId={tab?.id}
      disabled={disabled}
      movePreview={adjustment.movePreview}
      moveDisabled={adjustmentBlocked || namedTabs.length < 2}
      onSelect={selectTab}
      onRename={({ tabId }, name) =>
        submit(
          { kind: "rename", spaceId: space.id, ...(tabId && { tabId }), name },
          undefined,
          tabId ? layout.data?.version : undefined,
        )
      }
      layoutVersion={layout.data?.version}
      onClose={closeTab}
      onMove={moveTab}
      onStartMove={(tabId) => adjustment.move(tabId, namedTabs)}
      onNewSpace={createNewSpace}
      worktrees={{
        client,
        coreId: core.coreId,
        spaceId: space.id,
        spaceName,
        computer: core.machine?.name ?? (directory.name || "this computer"),
        source: repository && {
          commonDir: repository.commonDir,
          checkout: repository.checkout.path,
        },
      }}
      onWorktreeEntered={enterWorktreeSpace}
      agents={{
        client,
        coreId: core.coreId,
        launch: (preset) => createTab({ kind: "agent-preset", preset }),
      }}
      createPending={createSpace.isPending}
    />
  );
  const focusedAddress = focusedNode?.content?.terminal;
  const focusedProjected = useEnvironmentTerminal(client, core.coreId, focusedAddress);
  const focusedEntry = resolveProjectedTerminal(
    client,
    focusedProjected,
    core.terminals,
    focusedAddress,
  );
  const focusedCwd = focusedEntry?.cwd;
  const focusedReported = focusedAddress
    ? paneEntry(inbox?.entries ?? [], {
        environmentId,
        coreId: core.coreId,
        address: focusedAddress,
      })
    : undefined;

  // Register focus on the displayed Pane before paint so Inbox, Space, Files rail, and Scratch update on the same frame.
  const focusAddress = focusedNode?.type === "block" ? focusedNode.content?.terminal : undefined;
  const focusFilePath =
    !focusAddress && focusedNode?.type === "block" ? focusedNode.content?.file?.path : undefined;
  const focusSpaceId = !focusAddress && !focusFilePath ? space?.id : undefined;
  const focusSpaceFolder =
    !focusAddress && !focusFilePath && typeof space?.folder === "string" ? space.folder : null;
  const focusCwd = focusedReported?.cwd ?? focusedCwd ?? null;
  const focusTitle =
    focusedNode?.title ||
    focusedReported?.title ||
    focusedEntry?.name ||
    focusedEntry?.title ||
    focusAddress ||
    "Pane";
  const focusPaneId = focusedNode?.type === "block" ? focusedNode.id : undefined;
  useLayoutEffect(() => {
    if (!focusAddress || windowRole === "hidden") return;
    const release = publishFocusedTerminal(stores, {
      environmentId,
      coreId: core.coreId,
      address: focusAddress,
      cwd: focusCwd,
      title: focusTitle,
      paneId: focusPaneId,
    });
    // Focused terminal registered: Inbox now follows it, clearing any in-place presentation hint.
    windowScene.selection.settleFocus();
    return release;
  }, [
    stores,
    environmentId,
    core.coreId,
    focusAddress,
    focusCwd,
    focusTitle,
    focusPaneId,
    windowRole,
    windowScene,
  ]);
  useLayoutEffect(() => {
    if (windowRole === "hidden") return;
    let target: FocusedRootTarget | undefined;
    if (focusAddress) {
      target = {
        kind: "terminal",
        environmentId,
        coreId: core.coreId,
        address: focusAddress,
        cwd: focusCwd,
        paneId: focusPaneId,
      };
    } else if (focusFilePath) {
      target = {
        kind: "file",
        environmentId,
        coreId: core.coreId,
        path: focusFilePath,
        paneId: focusPaneId,
      };
    } else if (focusSpaceId) {
      target = {
        kind: "space",
        environmentId,
        coreId: core.coreId,
        spaceId: focusSpaceId,
        folder: focusSpaceFolder,
      };
    }
    if (!target) return;
    publishFocusedRoot(target);
    return () => clearFocusedRoot(target);
  }, [
    environmentId,
    core.coreId,
    focusAddress,
    focusCwd,
    focusFilePath,
    focusPaneId,
    focusSpaceId,
    focusSpaceFolder,
    windowRole,
  ]);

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

  return (
    <WorkbenchAreaFrame
      panes={panes}
      tabs={tabBar}
      leading={leading}
      trailing={
        <>
          <WorkbenchTabStatus directory={directory} viewers={viewers} />
          {filesToggle}
          <ScratchEntrySlot />
        </>
      }
      notices={notices}
    >
      {adjustment.dialog}
      {space && tab && spaceTarget && focused && (
        <WorkbenchNavigation
          spaceId={space.id}
          tabId={tab.id}
          tabs={namedTabs}
          root={tab.root}
          expanded={expanded}
          focused={focused}
          target={spaceTarget}
          blocked={
            coreLink.lost || layoutUnavailable ? "Current workbench is unavailable" : undefined
          }
          selectTab={navigateTab}
          focusPane={({ paneId, element, input, resumeSource }) => {
            focusPane(paneId);
            if (element.querySelector(".terminal-viewport"))
              requestPaneFocus(
                stores,
                { environmentId, coreId: core.coreId, spaceId: space.id, tabId: tab.id, paneId },
                input,
                { target: element, resumeSource },
              );
            else resumeSource?.();
          }}
        />
      )}
      <Dialog
        open={!!ending}
        onOpenChange={(open) => {
          if (!open) setEnding(undefined);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>End terminal?</DialogTitle>
            <DialogDescription>
              The terminal will stop running and other observers will be disconnected.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setEnding(undefined)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={!canConfirmEnd} onClick={confirmEnd}>
              End terminal
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {creating && (
        <NewTerminalDialog
          computers={dialogComputers(
            getCachedEnvironmentProjection(client)?.directory ?? directory,
            computers,
          )}
          current={
            space && { environmentId, coreId: core.coreId, spaceId: space.id, cwd: focusedCwd }
          }
          focused={
            space && tab && focused && focusedNode?.type === "block"
              ? {
                  environmentId,
                  coreId: core.coreId,
                  spaceId: space.id,
                  tabId: tab.id,
                  paneId: focused,
                }
              : undefined
          }
          initialPlacement="tab"
          onCreated={created}
          onClose={cancelCreating}
        />
      )}
      {core.machine && core.machine.state !== "connected" && (
        <Alert
          variant="destructive"
          data-slot="machine-disconnected"
          data-target={core.machine.name}
          data-state={core.machine.state}
        >
          <AlertDescription>{machineTargetBannerText(core.machine)}</AlertDescription>
        </Alert>
      )}
      {layout.isPending && (
        <p role="status" className="workbench-empty">
          Loading layout…
        </p>
      )}
      {showsLayoutError({
        isError: layoutUnavailable,
        coreLost: coreLink.lost,
        machine: core.machine,
      }) && (
        <Alert variant="destructive">
          <AlertDescription>Could not load layout. Retrying…</AlertDescription>
        </Alert>
      )}
      {showEditError && (
        <Alert variant="destructive">
          <AlertDescription>
            <span>
              {edit.error instanceof EndTargetChanged
                ? "Layout changed. Select the terminal again and confirm ending it."
                : "Layout change was not confirmed. Check the layout and terminal status."}
            </span>
            {editedIntent &&
              editedIntent.kind !== "close-pane" &&
              editedIntent.kind !== "close-tab" && (
                <Button
                  type="button"
                  variant="secondary"
                  size="small"
                  disabled={disabled}
                  onClick={() => submit(editedIntent)}
                >
                  Retry
                </Button>
              )}
          </AlertDescription>
        </Alert>
      )}
      {!!edit.data?.releaseFailures?.length && (
        <Alert variant="destructive">
          <AlertDescription>
            Layout updated, but cleanup could not be confirmed for these terminals. Check their
            status:
            {edit.data.releaseFailures.map(({ address, operation, reason }) => (
              <span key={`${operation}:${address}`}>
                {" "}
                {address} (
                {reason === "still_in_layout"
                  ? "still in layout; not ended"
                  : operation === "end"
                    ? "could not confirm whether it ended"
                    : "could not confirm whether shared tag was cleared"}
                )
              </span>
            ))}
          </AlertDescription>
        </Alert>
      )}
      {edit.data?.obsolete && editedIntent?.kind !== "move-pane" && (
        <p role="status">Layout changed on another device. Select the pane or tab again.</p>
      )}
      {layout.data &&
        !space &&
        (core.terminals.length === 0 ? (
          <EmptyWorkArea
            kind="noTerminals"
            local={!remoteMounts}
            primaryDisabled={disabled || createSpace.isPending}
            onPrimary={createFirstTerminal}
          />
        ) : (
          <p className="workbench-empty">No Spaces on this computer yet.</p>
        ))}
      {space && (
        <RuntimeScopeContext value={runtimeScope}>
          <PaneInboxContext value={paneInbox}>
            <div
              ref={setStageElement}
              className="workbench-stage"
              data-canvas-stage={stage ? "" : undefined}
            >
              {!tab &&
                (core.terminals.length === 0 ? (
                  <div className="workbench-tree" data-scene-space={space.id} data-scene-tab="">
                    <EmptyWorkArea
                      kind="noTerminals"
                      local={!remoteMounts}
                      primaryDisabled={disabled || Boolean(createBlocked)}
                      onPrimary={() => void createNewTab()}
                    />
                  </div>
                ) : (
                  <EmptySpacePanel spaceId={space.id} />
                ))}
              {panels.map(({ space: item, tab: entry, visible }) => {
                const panelExpanded = visible ? expanded : undefined;
                return (
                  <WorkbenchTabPanel
                    key={`${item.id}:${entry.id}`}
                    environmentId={environmentId}
                    coreId={core.coreId}
                    spaceId={item.id}
                    tab={entry}
                    stage={stage}
                    layoutVersion={layout.data?.version}
                    visible={visible}
                    computerActive={computerActive}
                    live={
                      computerActive && visible && pageVisible && !coreLink.lost && !machineOffline
                    }
                    focused={visible ? focused : undefined}
                    expanded={panelExpanded}
                    canZoom={visible && canZoom}
                    adjustable={visible && !adjustmentBlocked}
                    splitPreview={visible ? adjustment.splitPreview : undefined}
                    disabled={disabled}
                    dragDisabled={movePaneUnsupported}
                    repository={layout.data?.repositories?.[item.id]}
                    recoveries={coreLink.recoveries}
                    machine={core.machine}
                    machineRecoveries={machineRecoveries}
                    actions={paneActions}
                  />
                );
              })}
            </div>
          </PaneInboxContext>
        </RuntimeScopeContext>
      )}
    </WorkbenchAreaFrame>
  );
}

const NO_SPACES: readonly never[] = [];

function EmptySpacePanel({ spaceId }: { spaceId: string }) {
  return (
    <div className="workbench-tree" data-scene-space={spaceId} data-scene-tab="">
      <p className="workbench-empty">No tabs in this Space yet.</p>
    </div>
  );
}

/** First Pane in the layout tree (depth-first). */
function firstPane(node: LayoutNode): string {
  if (node.type === "row" || node.type === "column") {
    const [child] = node.children ?? [];
    return child ? firstPane(child) : node.id;
  }
  return node.id;
}

function spaceEntryTab<Tab extends { id: string }>(
  space: { id: string; tabs: readonly Tab[] },
  remembered: ReadonlyMap<string, string>,
): Tab | undefined {
  return space.tabs.find(({ id }) => id === remembered.get(space.id)) ?? space.tabs[0];
}

const pageVisibility = {
  getState: () => !document.hidden,
  getInitialState: () => true,
  subscribe(change: (next: boolean, previous: boolean) => void) {
    const notify = () => change(!document.hidden, document.hidden);
    document.addEventListener("visibilitychange", notify);
    return () => document.removeEventListener("visibilitychange", notify);
  },
};

/** Page is in the foreground: pages hidden in the background do not count as Pane-visible (do not take control). */
function usePageVisible() {
  return useStore(pageVisibility, (visible) => visible);
}
