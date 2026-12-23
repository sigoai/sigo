import { mount, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type {
  ComputerSnapshot,
  CoreLogEntryVm,
  LayoutShellSnapshot,
  ShellSnapshot,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  TabBarSliceVm,
  WindowChromeSliceVm,
} from "sigo-native";

import { DesktopShell } from "../DesktopShell.tsx";
import type { LoadCoreLog } from "./CoreLogDialog.tsx";
import { type CoreLostPhase, DeskStateCoreLostView } from "./DeskStateCoreLostView.tsx";
import { fixturePaneEditDefaults } from "./fixture-snapshots.ts";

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
  { platform: "desktop", phase: "connected" },
  { platform: "desktop", phase: "grace" },
  { platform: "desktop", phase: "reconnecting" },
  { platform: "desktop", phase: "warning", log: "closed" },
  { platform: "desktop", phase: "warning", log: "entries" },
  { platform: "desktop", phase: "warning", log: "loading" },
  { platform: "desktop", phase: "warning", log: "empty" },
  { platform: "desktop", phase: "warning", log: "failed" },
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
  windowTitle: "Sigo",
  statusLabel: "Workbench ready",
  counter: 0,
  revision: 1,
  reducedMotion: true,
  openAtLogin: false,
  lastExternalUrl: "",
  runtimeReady: true,
  automationActive: false,
  connectionState: phase === "connected" ? "connected" : "reconnecting",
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
  panes: [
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
  computerFilter: "this",
  themePreference: "system",
  theme: "dark",
  density: "comfortable",
});

const sidebarSpaces = signal<SidebarSpacesSliceVm>({
  filter: "this",
  signedIn: false,
  activeEnvironmentId: "local",
  activeSpaceId: "space-1",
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
});

const sidebarInbox = signal<SidebarInboxSliceVm>({
  connected: phase === "connected",
  inboxCollapsed: false,
  needsYouCount: 0,
  hasFallback: false,
  fallback: [],
  groups: [],
  entries: [],
  approvals: [],
  handoff: null,
});

const tabBar = signal<TabBarSliceVm>({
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
});

const layoutSnap = signal<LayoutShellSnapshot>({
  ...fixturePaneEditDefaults,
  connected: true,
  coreId: "core-fixture",
  version: 1,
  revision: 1,
  windowTitle: "Sigo",
  theme,
  fullScreen: false,
  sidebarCollapsed: false,
  sidebarToggleX: 78,
  searchIconX: 18,
  sidebarToggleAlignedWithSearch: false,
  activeSpaceId: "space-1",
  activeTabId: "tab-1",
  focusedPaneId: "p1",
  zoomedPaneId: "",
  spaces: [{ id: "space-1", name: "sigo", tabCount: 1, active: true, folder: "/Users/dev/sigo" }],
  tabs: [{ id: "tab-1", name: "claude", paneCount: 1, active: true, available: true }],
  activeTreeJson: "",
  stagePanes: [{ paneId: "p1", x: 0, y: 0, width: 960, height: 760, visible: true, zoomed: false }],
  stageDividers: [],
  stageGap: 6,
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
      zoomed: false,
      solo: true,
      exited: false,
      fitLocked: false,
    },
  ],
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
  undoToast: { visible: false, seq: 0, variant: "info", text: "", detail: "", canUndo: false },
  closedHistoryLen: 0,
  editWriteCount: 0,
  liveResizePresentCount: 0,
  lastCopiedTerminalId: "",
});

const computerSnap = signal<ComputerSnapshot>({
  servicePhase: phase === "connected" ? "running" : "offline",
  startupRecovery: false,
  canUpdateComputer: false,
  incompatibleDaemonVersion: "",
  actionError: "",
  actionInFlight: false,
  daemonHolder: "desktop",
  daemonPid: 1234,
  transportBannerVisible: false,
  plannedRestartInFlight: false,
  corePhase: phase,
  coreSocket: "~/.local/state/herdr/core.sock",
  coreSourceKind: "scanned",
  coreCount: 1,
  directoryFreshness: "fresh",
  powerState: "idle",
  inputAllowed: phase === "connected",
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
  trayStatus: phase === "connected" ? "Online" : "Offline",
  directoryEventCount: 1,
  revision: 1,
});

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    title="Sigo"
    titleBar={{ style: "hidden", height: 44, controlsOffset: { x: 18, y: 15 } }}
    defaultSize={{ width: 1440, height: 900 }}
  >
    {() => (
      <DesktopShell
        snapshot={shellSnap}
        windowChrome={windowChrome}
        sidebarSpaces={sidebarSpaces}
        sidebarInbox={sidebarInbox}
        tabBar={tabBar}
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
            // shell's own card reads the log through `SigoComputer`.
            ...(log && {
              coreLost: () => (
                <DeskStateCoreLostView
                  phase={phase}
                  socketPath={computerSnap().coreSocket}
                  onRetry={() => {}}
                  onUseAnotherSocket={() => {}}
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
