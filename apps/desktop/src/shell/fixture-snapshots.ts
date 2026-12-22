import type {
  ComputerSnapshot,
  LayoutShellSnapshot,
  ShellSnapshot,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  TabBarSliceVm,
  WebSurfaceSnapshot,
  WindowChromeSliceVm,
} from "sigo-native";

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
    filePeekOpen: false,
    filePeekPath: "",
    filePeekCanOpenExternally: false,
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
};

export function makeFixtureLayoutSnapshot(
  theme: "dark" | "light",
  sidebarCollapsed: boolean,
  fullScreen: boolean,
  hasSpace: boolean,
): LayoutShellSnapshot {
  return {
    ...fixturePaneEditDefaults,
    connected: true,
    coreId: "core-fixture",
    version: 1,
    revision: 1,
    windowTitle: "Sigo",
    theme,
    fullScreen,
    sidebarCollapsed,
    sidebarToggleX: 78,
    searchIconX: 18,
    sidebarToggleAlignedWithSearch: fullScreen,
    activeSpaceId: hasSpace ? "space-1" : "",
    activeTabId: hasSpace ? "tab-1" : "",
    focusedPaneId: hasSpace ? "p1" : "",
    zoomedPaneId: "",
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
      loading: false,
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
    undoToast: { visible: false, variant: "info", text: "", detail: "", canUndo: false },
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
    computerFilter: "this",
    themePreference: theme === "light" ? "light" : "dark",
    theme,
    density: "comfortable",
  };
}

export function makeFixtureSidebarSpaces(): SidebarSpacesSliceVm {
  return {
    filter: "this",
    signedIn: false,
    activeEnvironmentId: "local",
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
            active: true,
            folder: "/Users/dev/sigo",
            checkoutPath: "/Users/dev/sigo",
          },
        ],
        remoteMachines: [],
      },
    ],
  };
}

export function makeFixtureSidebarInbox(): SidebarInboxSliceVm {
  return {
    connected: true,
    inboxCollapsed: false,
    needsYouCount: 0,
    hasFallback: false,
    fallback: [],
    groups: [],
    entries: [],
    approvals: [],
    handoff: null,
  };
}

export function makeFixtureTabBar(): TabBarSliceVm {
  return {
    environmentId: "local",
    spaceId: "space-1",
    spaceName: "sigo",
    activeTabId: "tab-1",
    viewerPresence: "",
    directoryFreshness: "fresh",
    tabs: [
      {
        id: "tab-1",
        title: "claude",
        explicitName: null,
        paneCount: 1,
        active: true,
        zoomed: false,
        available: true,
        programKey: "claude",
        programName: "Claude Code",
        isAgent: true,
        agentState: "In progress",
      },
    ],
  };
}

export function makeFixtureComputerSnapshot(corePhase = "connected"): ComputerSnapshot {
  return {
    servicePhase: corePhase === "connected" ? "running" : "offline",
    startupRecovery: false,
    canUpdateComputer: false,
    incompatibleDaemonVersion: "",
    actionError: "",
    actionInFlight: false,
    daemonHolder: "desktop",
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
    startupFailureVersion: "",
    startupFailureCode: "",
    startupFailureMessage: "",
    startupFailureCount: 0,
    startupFailureAtMs: 0,
    degradedCount: 0,
    degradedSummary: "",
    degradedModules: [],
    openAtLogin: false,
    loginItemPolicy: "autoFollow",
    startedHidden: false,
    windowOpen: true,
    trayStatus: corePhase === "connected" ? "Online" : "Offline",
    directoryEventCount: 1,
    revision: 1,
  };
}

export function makeFixtureWebSurface(theme: "dark" | "light"): WebSurfaceSnapshot {
  return {
    mounted: true,
    ready: true,
    presentation: { kind: "workbench" },
    activeTabId: "tab-workspaces",
    activeRoute: "/?workspaces=ws-1",
    activeTitle: "Workspaces",
    mountedTabs: 1,
    openTabs: [],
    peekTabId: "",
    peekRoute: "",
    peekTitle: "",
    theme,
    resolvedTheme: theme,
    density: "comfortable",
    reducedMotion: true,
    devOrigin: "",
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
