import { type Accessor, signal } from "nsh";
import type {
  FilesRailSliceVm,
  LayoutShellSnapshot,
  ScratchSnapshot,
  ShellSnapshot,
  SidebarChromeSnapshot,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  WaitingSliceVm,
  WebSurfaceSnapshot,
  WindowChromeSliceVm,
} from "sigo-native";

import { EMPTY_FILES_RAIL_SLICE } from "../files/index.ts";
import { HIDDEN_NOTICE } from "../workbench/chrome/notice-fixture-data.ts";
import { DEFAULT_SIDEBAR_CHROME, type ShellChromeActions } from "./shell-chrome.ts";
import type { ShellSignals } from "./shell-signals.ts";

/** Stands in for the native owner of the sidebar and the Files rail. */
export function makeFixtureSidebarChrome(
  initial: Partial<SidebarChromeSnapshot> = {},
  rail: FilesRailSliceVm = EMPTY_FILES_RAIL_SLICE,
) {
  const filesRail = signal<FilesRailSliceVm>(rail);
  const sidebarChrome = signal<SidebarChromeSnapshot>({ ...DEFAULT_SIDEBAR_CHROME, ...initial });
  const change = (next: Partial<SidebarChromeSnapshot>) =>
    sidebarChrome.set({ ...sidebarChrome(), ...next });
  const chromeActions: ShellChromeActions = {
    toggleSidebar: () => change({ sidebarCollapsed: !sidebarChrome().sidebarCollapsed }),
    setFilesRailOpen: (filesRailOpen) => change({ filesRailOpen }),
    setFilesRailView: (activeTab) => filesRail.set({ ...filesRail(), activeTab }),
  };
  return { sidebarChrome, chromeActions, filesRail };
}

export function fixtureShellSignals(snapshot: Accessor<ShellSnapshot>): ShellSignals {
  return {
    window: () => snapshot().window,
    connection: () => snapshot().connection,
    terminal: () => snapshot().terminal,
    panes: () => snapshot().panes,
  };
}

export function makeFixtureShellSnapshot(hasPane: boolean): ShellSnapshot {
  return {
    window: {
      windowTitle: "Sigo",
      statusLabel: "Workbench ready",
      counter: 0,
      reducedMotion: true,
      openAtLogin: false,
      lastExternalUrl: "",
    },
    runtimeReady: true,
    automationActive: false,
    connection: {
      connectionState: "connected",
      environmentId: "local",
      daemonPid: 1234,
    },
    terminal: {
      terminalFontFamily: "JetBrains Mono",
      terminalFontSizePx: 13,
      terminalOptionAsAlt: "false",
      terminalColorScheme: "theme",
      terminalCopyOnSelect: false,
      secureKeyboardEntry: false,
      secureKeyboardEntryManual: false,
    },
    panes: hasPane
      ? [
          {
            paneId: "p1",
            terminalId: "t1",
            mountKey: 1,
            title: "claude",
            cols: 120,
            rows: 36,
            visible: true,
            focused: true,
            controlState: "Controlled",
            otherHolder: "",
            viewers: [],
            viewerPresenceLabel: "",
            viewport: {
              scrollbackRowsFromBottom: 0,
              atBottom: true,
              historyBoundary: "",
            },
            search: {
              open: false,
              query: "",
              caseSensitive: false,
              matchTotal: 0,
              activeIndex: 0,
            },
            fontFamily: "JetBrains Mono",
            fontSizePx: 13,
            input: {
              passwordInput: false,
              keyboardAccess: "input",
              inputGated: false,
            },
            isRemoteMachine: false,
            kittyPlacementCount: 0,
          },
        ]
      : [],
  };
}

export const fixturePaneEditDefaults = {
  waitingPaneIds: [],
  pendingInputRecoveryIds: [],
  closingPaneIds: [],
  paneEditFrame: 0,
  paneEditNotice: "",
  paneEditNoticeId: 0,
  paneResize: { paneId: "", dividers: [], stoppedId: 0, stoppedPaneId: "" },
};

export function makeFixtureLayoutSnapshot(
  theme: "dark" | "light",
  fullScreen: boolean,
  hasSpace: boolean,
): LayoutShellSnapshot {
  return {
    ...fixturePaneEditDefaults,
    connected: true,
    environmentId: "local",
    coreId: "core-fixture",
    version: 1,
    windowTitle: "Sigo",
    theme,
    fullScreen,
    sidebarToggleX: 78,
    searchIconX: 18,
    sidebarToggleAlignedWithSearch: fullScreen,
    activeSpaceId: hasSpace ? "space-1" : "",
    activeTabId: hasSpace ? "tab-1" : "",
    focusedPaneId: hasSpace ? "p1" : "",
    zoomedPaneId: "",
    focusDirections: [],
    spaces: hasSpace
      ? [{ id: "space-1", name: "sigo", tabCount: 1, active: true, folder: "/Users/dev/sigo" }]
      : [],
    tabs: hasSpace
      ? [{ id: "tab-1", name: "claude", paneCount: 1, active: true, available: true }]
      : [],

    stagePanes: hasSpace
      ? [
          {
            paneId: "p1",
            x: 0,
            y: 0,
            width: 960,
            height: 760,
            visible: true,
            zoomed: false,
            alone: true,
          },
        ]
      : [],
    keptPanes: [],
    stageDividers: [],
    stageGap: 6,
    panes: hasSpace
      ? [
          {
            paneId: "p1",
            terminalId: "t1",
            title: "claude",
            agentState: "In progress",
            controlState: "Controlled",
            cols: 120,
            rows: 36,
            visible: true,
            focused: true,
            split: {
              zoomed: false,
              solo: true,
              fitLocked: false,
            },
            exited: false,
          },
        ]
      : [],
    worktreePicker: {
      open: false,
      mode: "open",
      query: "",
      error: "",
      sourceCommonDir: "",
      sourceCheckout: "",
      entries: [],
    },
    peek: {
      open: false,
      paneId: "",
      terminalId: "",
      title: "",
      parentTerminalId: "",
      parentTitle: "",
      agentState: "Idle",
      controlMode: "Observing",
      fitMode: "fitted",
      boardState: "fitted",
      terminal: { kind: "ready" },
      cols: 80,
      rows: 24,
      menuOpen: false,
      depth: 0,
      helpers: [],
    },
    undoToast: HIDDEN_NOTICE,
    closingTerminalIds: [],
    closedHistoryLen: 0,
    editWriteCount: 0,
    liveResizePresentCount: 0,
    lastCopiedTerminalId: "",
  };
}

export function makeFixtureWindowChrome(theme: "dark" | "light" = "dark"): WindowChromeSliceVm {
  return {
    windowTitle: "Sigo",
    activeEnvironmentId: "local",
    activeComputerName: "This computer",
    activeSpaceId: "space-1",
    activeSpaceName: "sigo",
    activeTabId: "tab-1",
    activePaneId: "p1",
    connectionState: "connected",
    directoryFreshness: "fresh",
    viewerPresence: "",
    reducedMotion: true,
    signedIn: false,
    themePreference: theme === "light" ? "light" : "dark",
    theme,
    density: "comfortable",
  };
}

export function makeFixtureSidebarSpaces(): SidebarSpacesSliceVm {
  return {
    signedIn: false,
    activeEnvironmentId: "local",
    activeCoreId: "core-fixture",
    activeSpaceId: "space-1",
    shownEnvironmentId: null,
    computers: [
      {
        environmentId: "local",
        name: "This computer",
        isSelf: true,
        status: "online",
        online: true,
        serviceOnline: true,
        lastSeenAtMs: null,
        latencyMs: null,
        statusMessage: "",
        permissions: {
          canCreate: true,
          canRemove: false,
        },
        freshness: "fresh",
        spaces: [
          {
            environmentId: "local",
            coreId: "core-fixture",
            spaceId: "space-1",
            displayName: "sigo",
            worktree: {
              nested: false,
              isDefaultBranch: true,
              linked: false,
            },
            parentSpaceId: null,
            branch: "main",
            behind: null,
            highestAgentState: "In progress",
            tabCount: 1,
            terminals: [],
            folder: "/Users/dev/sigo",
            checkoutPath: "/Users/dev/sigo",
            isRemoteMachine: false,
            machineName: null,
            online: true,
          },
        ],
        remoteMachines: [],
      },
    ],
  };
}

/** What waits, as the native projection says it. */
export function makeFixtureWaiting(counts: Partial<WaitingSliceVm["counts"]> = {}): WaitingSliceVm {
  return { counts: { bots: 0, terminals: 0, workspaces: 0, ...counts }, things: [] };
}

export function makeFixtureSidebarInbox({
  entries = [],
  approvals = [],
}: Partial<Pick<SidebarInboxSliceVm, "entries" | "approvals">> = {}): SidebarInboxSliceVm {
  return {
    connected: true,
    problem: null,
    inboxCollapsed: false,
    hasFallback: false,
    fallback: [],
    groups: [],
    entries,
    approvals,
    handoff: null,
  };
}

export {
  makeFixtureApproval,
  makeFixtureInboxEntry,
  makeFixtureLentEntry,
  makeFixtureQuestion,
} from "./inbox-fixtures.ts";

export { makeFixtureComputerSnapshot, makeFixtureUpdaterSnapshot } from "./computer-fixtures.ts";

export function makeFixtureWebSurface(theme: "dark" | "light"): WebSurfaceSnapshot {
  return {
    host: { kind: "ready" },
    presentation: { kind: "workbench" },
    activeTabId: "tab-workspaces",
    activeRoute: "/?workspaces=ws-1",
    activeTitle: "Workspaces",
    mountedTabs: 1,
    openTabs: [],
    rightPanel: { kind: "none" },
    peekTabId: "",
    peekRoute: "",
    peekTitle: "",
    dialog: false,
    behindRoute: "",
    placePages: { bots: null, workspaces: null },
    theme,
    resolvedTheme: theme,
    density: "comfortable",
    pageZoomPercent: 100,
    reducedMotion: true,
    serviceOrigin: "https://api.sigo.sh",
    accountId: "acct-1",
    lastFocusTarget: "pane",
    blockedBridgeCount: 0,
    blockedNavigationCount: 0,
    storeWipeCount: 0,
    lastWipedAccountId: "",
    lastWipedStoreUuid: "",
  };
}

/** The Web surface with a page of it in front. */
export function makeFixturePageSurface(
  route: string,
  over: Partial<WebSurfaceSnapshot> = {},
): WebSurfaceSnapshot {
  return {
    ...makeFixtureWebSurface("light"),
    presentation: { kind: "page" },
    activeRoute: route,
    ...over,
  };
}

export function makeFixtureScratchSnapshot(
  overrides: Partial<ScratchSnapshot> = {},
): ScratchSnapshot {
  return {
    open: false,
    phase: "hidden",
    paneId: "p1",
    terminalId: "t1",
    root: "~/repos/sigo",
    name: "sigo",
    heading: "Scratch · sigo",
    zoomed: false,
    focusTarget: "main-pane",
    controls: { pasteMenuEnabled: true, searchCommandEnabled: true },
    searchOpen: false,
    pasteGeneration: 0,
    generation: 0,
    error: "",
    recoveryAction: "",
    rootSource: "terminal",
    spaceId: "sp-1",
    availability: { foregroundBusy: false, canOpen: true, hasLiveSession: true },
    disabledReason: "",
    placement: "idle",
    heightRatio: 0.4,
    heightPx: 340,
    stageWidthPx: 1164,
    stageHeightPx: 850,
    sheetWidthPx: 1168,
    sheetHeightPx: 342,
    cols: 96,
    rows: 15,
    pendingInputBytes: 0,
    ...overrides,
  };
}
