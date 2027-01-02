import { mount, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type {
  ComputerSnapshot,
  CoreLogEntryVm,
  LayoutShellSnapshot,
  ShellSnapshot,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  WindowChromeSliceVm,
} from "sigo-native";

import { DesktopShell } from "../DesktopShell.tsx";
import { HIDDEN_NOTICE } from "../workbench/chrome/notice-fixture-data.ts";
import type { LoadCoreLog } from "./CoreLogDialog.tsx";
import { type CoreLostPhase, DeskStateCoreLostView } from "./DeskStateCoreLostView.tsx";
import { fixtureShellSignals, fixturePaneEditDefaults } from "./fixture-snapshots.ts";

/**
 * Component-state matrix fixture for `DeskStateCoreLost` (`docs/design/DeskStateCoreLost.dc.html`).
 *
 * Captured via `nsh test --target macos` using `app.window("fixture").screenshot()` (see
 * `apps/desktop/scripts/capture-fixtures.mjs`).
 */
export const FIXTURE_BOARD = "DeskStateCoreLost";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { phase: "reconnecting" },
  { phase: "warning", log: "closed" },
  { phase: "warning", log: "entries" },
  { phase: "warning", log: "loading" },
  { phase: "warning", log: "empty" },
  { phase: "warning", log: "failed" },
] as const;

const PHASES: readonly CoreLostPhase[] = ["connected", "grace", "reconnecting", "warning"];

const entry = (
  time: readonly [number, number, number],
  fields: Partial<CoreLogEntryVm>,
): CoreLogEntryVm => ({
  atMs: new Date(2026, 11, 22, ...time).getTime(),
  kind: "unreachable",
  detail: "~/.local/state/herdr/core.sock",
  scope: "local_core",
  stage: "connect",
  code: null,
  durationMs: null,
  attempt: null,
  generation: null,
  outcome: null,
  ...fields,
});

/** The board's log, oldest first as the Host daemon returns it. */
const LOG: readonly CoreLogEntryVm[] = [
  entry([9, 12, 31], { stage: "rpc", code: "ok", outcome: "ok" }),
  entry([9, 12, 40], { scope: "companion", code: "ok", outcome: "recovered" }),
  entry([14, 3, 8], { stage: "heartbeat", code: "timeout", outcome: "failed", durationMs: 5000 }),
  entry([14, 3, 9], {
    scope: "terminal_host",
    stage: "close",
    code: "host_disconnected",
    outcome: "reconnecting",
    attempt: 1,
  }),
  entry([14, 3, 16], { code: "connect_failed", outcome: "failed", durationMs: 3 }),
  entry([14, 3, 24], { code: "connect_failed", outcome: "failed", durationMs: 2 }),
];

const LOG_REPLIES: Readonly<Record<string, LoadCoreLog>> = {
  entries: () => Promise.resolve(LOG),
  loading: () => new Promise(() => {}),
  empty: () => Promise.resolve([]),
  failed: () => Promise.reject(new Error("local environment not connected")),
};

async function readFixtureState(): Promise<{
  readonly phase: CoreLostPhase;
  readonly log: LoadCoreLog | undefined;
}> {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    const parsed = JSON.parse(raw ?? "{}") as { phase?: unknown; log?: unknown };
    return {
      phase: PHASES.find((known) => known === parsed.phase) ?? "reconnecting",
      log: typeof parsed.log === "string" ? LOG_REPLIES[parsed.log] : undefined,
    };
  } catch {
    // Fall back to the board's default state when fixture storage is malformed.
    return { phase: "reconnecting", log: undefined };
  }
}

async function readFixtureTheme(): Promise<"dark" | "light"> {
  return (await Storage.getItem("sigo_fixture_theme")) === "light" ? "light" : "dark";
}

const { phase, log } = await readFixtureState();
const theme = await readFixtureTheme();

const shellSnap = signal<ShellSnapshot>({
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
    connectionState: phase === "connected" ? "connected" : "reconnecting",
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
  panes: [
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
  ],
});

const windowChrome = signal<WindowChromeSliceVm>({
  windowTitle: "Sigo",
  activeEnvironmentId: "local",
  activeComputerName: "This computer",
  activeSpaceId: "space-1",
  activeSpaceName: "sigo",
  activeTabId: "tab-1",
  activePaneId: "p1",
  connectionState: phase === "connected" ? "connected" : "reconnecting",
  directoryFreshness: "fresh",
  viewerPresence: "",
  reducedMotion: true,
  signedIn: false,
  themePreference: "system",
  theme: "dark",
  density: "comfortable",
});

const sidebarSpaces = signal<SidebarSpacesSliceVm>({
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
      status: phase === "connected" ? "online" : "offline",
      online: phase === "connected",
      serviceOnline: phase === "connected",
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
});

const sidebarInbox = signal<SidebarInboxSliceVm>({
  connected: phase === "connected",
  problem: null,
  inboxCollapsed: false,
  needsYouCount: 0,
  hasFallback: false,
  fallback: [],
  groups: [],
  entries: [],
  approvals: [],
  handoff: null,
});

const layoutSnap = signal<LayoutShellSnapshot>({
  ...fixturePaneEditDefaults,
  connected: true,
  environmentId: "local",
  coreId: "core-fixture",
  version: 1,
  windowTitle: "Sigo",
  theme,
  fullScreen: false,
  sidebarToggleX: 78,
  searchIconX: 18,
  sidebarToggleAlignedWithSearch: false,
  activeSpaceId: "space-1",
  activeTabId: "tab-1",
  focusedPaneId: "p1",
  zoomedPaneId: "",
  focusDirections: [],
  spaces: [{ id: "space-1", name: "sigo", tabCount: 1, active: true, folder: "/Users/dev/sigo" }],
  tabs: [{ id: "tab-1", name: "claude", paneCount: 1, active: true, available: true }],
  stagePanes: [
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
  ],
  keptPanes: [],
  stageDividers: [],
  stageGap: 4,
  panes: [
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
  ],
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
});

const computerSnap = signal<ComputerSnapshot>({
  service: { kind: "running" },
  commandIssue: "none",
  actionError: "",
  actionInFlight: false,
  daemonPid: 1234,
  transport: "normal",
  corePhase: phase,
  coreSocket: "~/.local/state/herdr/core.sock",
  coreSourceKind: "scanned",
  coreCount: 1,
  directoryFreshness: "fresh",
  powerState: "idle",
  inputAllowed: phase === "connected",
  degradedCount: 0,
  degradedSummary: "",
  degradedModules: [],
  login: {
    openAtLogin: false,
    loginItemPolicy: "autoFollow",
    loginItemIssue: "none",
    startedHidden: false,
  },
  windowOpen: true,
  trayStatus: phase === "connected" ? "Online" : "Offline",
  directoryEventCount: 1,
});

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    title="Sigo"
    titleBar={{ style: "hidden", height: 60, controlsOffset: { x: 18, y: 23 } }}
    defaultSize={{ width: 1440, height: 900 }}
  >
    {() => (
      <DesktopShell
        snapshot={fixtureShellSignals(shellSnap)}
        windowChrome={windowChrome}
        sidebarSpaces={sidebarSpaces}
        sidebarInbox={sidebarInbox}
        layout={layoutSnap}
        computerSnapshot={computerSnap}
        slots={{
          mainStage: {
            workbench: () => (
              <View class="flex-1 p-4 bg-surface-pane rounded-(--radius-card) corner-squircle">
                <Text class="text-(--text-body) text-fg">claude</Text>
              </View>
            ),
            // With a log state the dialog starts open over the board's entries; without one the
            // shell's own notice reads the log through `SigoComputer`.
            ...(log && {
              coreLost: () => (
                <DeskStateCoreLostView
                  phase={phase}
                  onReconnect={() => {}}
                  onLoadCoreLog={log}
                  defaultLogOpen
                />
              ),
            }),
          },
        }}
      />
    )}
  </Window>
));
