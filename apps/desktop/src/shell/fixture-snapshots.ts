import { signal } from "nsh";
import type {
  ComputerSnapshot,
  FilesRailSliceVm,
  LayoutShellSnapshot,
  ScratchSnapshot,
  ShellSnapshot,
  SidebarChromeSnapshot,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  UpdaterSnapshot,
  WebSurfaceSnapshot,
  WindowChromeSliceVm,
} from "sigo-native";

import { EMPTY_FILES_RAIL_SLICE } from "../files/index.ts";
import { approvalKey, inboxTargetKey } from "../inbox/inbox-target.ts";
import { isPending } from "../inbox/index.ts";
import { entryNeedsYou } from "../sidebar/sidebar-row.ts";
import { HIDDEN_NOTICE } from "../workbench/chrome/notice-fixture-data.ts";
import { DEFAULT_SIDEBAR_CHROME, type ShellChromeActions } from "./shell-chrome.ts";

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

export function makeFixtureShellSnapshot(hasPane: boolean): ShellSnapshot {
  return {
    windowTitle: "Sigo",
    statusLabel: "Workbench ready",
    counter: 0,
    revision: 1,
    reducedMotion: true,
    openAtLogin: false,
    lastExternalUrl: "",
    runtimeReady: true,
    automationActive: false,
    connectionState: "connected",
    environmentId: "local",
    daemonPid: 1234,
    terminalFontFamily: "JetBrains Mono",
    terminalFontSizePx: 13,
    terminalOptionAsAlt: "false",
    terminalColorScheme: "theme",
    terminalCopyOnSelect: false,
    secureKeyboardEntry: false,
    secureKeyboardEntryManual: false,
    panes: hasPane
      ? [
          {
            paneId: "p1",
            terminalId: "t1",
            title: "claude",
            cols: 120,
            rows: 36,
            visible: true,
            focused: true,
            controlState: "Controlled",
            otherHolder: "",
            viewers: [],
            viewerPresenceLabel: "",
            scrollbackRowsFromBottom: 0,
            atBottom: true,
            historyBoundary: "",
            searchOpen: false,
            searchQuery: "",
            searchCaseSensitive: false,
            searchMatchTotal: 0,
            searchActiveIndex: 0,
            fontFamily: "JetBrains Mono",
            fontSizePx: 13,
            passwordInput: false,
            keyboardAccess: "input",
            inputGated: false,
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
    revision: 1,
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
    activeTreeJson: "",
    stagePanes: hasSpace
      ? [{ paneId: "p1", x: 0, y: 0, width: 960, height: 760, visible: true, zoomed: false }]
      : [],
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
            zoomed: false,
            solo: true,
            exited: false,
            fitLocked: false,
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
      agentState: "",
      controlMode: "Observing",
      fitMode: "auto",
      boardState: "default",
      loading: false,
      exited: false,
      exitCode: 0,
      hasExitCode: false,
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
        canCreate: true,
        canRemove: false,
        freshness: "fresh",
        spaces: [
          {
            environmentId: "local",
            coreId: "core-fixture",
            spaceId: "space-1",
            displayName: "sigo",
            nested: false,
            parentSpaceId: null,
            branch: "main",
            isDefaultBranch: true,
            behind: null,
            linked: false,
            highestAgentState: "In progress",
            tabCount: 1,
            terminals: [],
            active: true,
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

export function makeFixtureSidebarInbox({
  entries = [],
  approvals = [],
}: Partial<Pick<SidebarInboxSliceVm, "entries" | "approvals">> = {}): SidebarInboxSliceVm {
  return {
    connected: true,
    inboxCollapsed: false,
    // As the native projection counts: an agent that asks in two ways is one.
    needsYouCount: new Set([
      ...entries.filter(entryNeedsYou).map(({ target }) => inboxTargetKey(target)),
      ...approvals.filter(isPending).map(approvalKey),
    ]).size,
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
  makeFixtureQuestion,
} from "./inbox-fixtures.ts";

export function makeFixtureComputerSnapshot(corePhase = "connected"): ComputerSnapshot {
  return {
    service: { kind: "running" },
    actionError: "",
    actionInFlight: false,
    daemonPid: 1234,
    transportBannerVisible: false,
    plannedRestartInFlight: false,
    corePhase,
    coreSocket: "~/.local/state/herdr/core.sock",
    coreSourceKind: "scanned",
    coreCount: 1,
    directoryFreshness: "fresh",
    powerState: "idle",
    inputAllowed: corePhase === "connected",
    degradedCount: 0,
    degradedSummary: "",
    degradedModules: [],
    openAtLogin: false,
    loginItemPolicy: "autoFollow",
    loginItemIssue: "none",
    startedHidden: false,
    windowOpen: true,
    trayStatus: corePhase === "connected" ? "Online" : "Offline",
    directoryEventCount: 1,
    revision: 1,
  };
}

export function makeFixtureUpdaterSnapshot(currentVersion = "0.4.0"): UpdaterSnapshot {
  return {
    state: "upToDate",
    currentVersion,
    availableVersion: "",
    minimumVersion: "",
    releaseNotes: "",
    releaseNotesUrl: "",
    downloadUrl: "",
    progressPercent: 0,
    errorMessage: "",
    autoCheck: true,
    dismissedVersion: "",
    toastVisible: false,
    bannerRequired: false,
    restarting: false,
    suppressConnectionNotices: false,
    menuLabel: "Check for Updates...",
    menuEnabled: true,
    disabled: false,
    revision: 1,
  };
}

export function makeFixtureWebSurface(theme: "dark" | "light"): WebSurfaceSnapshot {
  return {
    host: { kind: "ready" },
    presentation: { kind: "workbench" },
    activeTabId: "tab-workspaces",
    activeRoute: "/?workspaces=ws-1",
    activeTitle: "Workspaces",
    mountedTabs: 1,
    openTabs: [],
    peekTabId: "",
    peekRoute: "",
    peekTitle: "",
    dialog: false,
    behindRoute: "",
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
    revision: 1,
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
    pasteMenuEnabled: true,
    searchCommandEnabled: true,
    searchOpen: false,
    observing: false,
    pasteGeneration: 0,
    generation: 0,
    error: "",
    recoveryAction: "",
    rootSource: "terminal",
    spaceId: "sp-1",
    foregroundBusy: false,
    canOpen: true,
    disabledReason: "",
    needsSpace: false,
    openAsPaneBusy: false,
    heightRatio: 0.4,
    heightPx: 340,
    stageWidthPx: 1164,
    stageHeightPx: 850,
    sheetWidthPx: 1168,
    sheetHeightPx: 342,
    cols: 96,
    rows: 15,
    pendingInputBytes: 0,
    hasLiveSession: true,
    revision: 1,
    ...overrides,
  };
}
