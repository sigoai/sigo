import { mount, signal, Storage } from "nsh";
import { Window } from "nsh/desktop";
import type {
  ComputerSnapshot,
  ShellSnapshot,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  WindowChromeSliceVm,
} from "sigo-native";

import { DesktopShell } from "../DesktopShell.tsx";
import type { EmptyWorkKind } from "../shell/DeskStateEmptyWorkView.tsx";

/**
 * Component-state matrix fixture for `DeskStateEmptyWork` (`docs/design/DeskStateEmptyWork.dc.html`).
 *
 * Renders the real persistent `DesktopShell` with `DeskStateEmptyWorkView` in the Main Stage, or
 * Home when only the terminals are missing.
 * Captured via `nsh test --target macos` using `app.window("fixture").screenshot()` (see
 * `apps/desktop/scripts/capture-fixtures.mjs`).
 */
export const FIXTURE_BOARD = "DeskStateEmptyWork";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { kind: "loading" },
  { kind: "noTerminals" },
  { kind: "noCore" },
] as const;

async function readFixtureKind(): Promise<EmptyWorkKind | "noTerminals"> {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    if (!raw) return "noTerminals";
    const parsed = JSON.parse(raw) as { kind?: unknown };
    return parsed.kind === "noCore" || parsed.kind === "loading" ? parsed.kind : "noTerminals";
  } catch {
    // Fall back to default state when fixture storage is absent or malformed.
    return "noTerminals";
  }
}

const initialKind = await readFixtureKind();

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
  connectionState: initialKind === "noTerminals" ? "connected" : "disconnected",
  environmentId: "local",
  daemonPid: 0,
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
  panes: [],
});

const windowChrome = signal<WindowChromeSliceVm>({
  windowTitle: "Sigo",
  activeEnvironmentId: "local",
  activeComputerName: "This computer",
  activeSpaceId: "",
  activeSpaceName: "",
  activeTabId: "",
  activePaneId: "",
  connectionState: initialKind === "noTerminals" ? "connected" : "disconnected",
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
  activeSpaceId: "",
  computers: [
    {
      environmentId: "local",
      name: "This computer",
      isSelf: true,
      status: initialKind === "noCore" ? "offline" : "online",
      online: initialKind !== "noCore",
      serviceOnline: initialKind !== "noCore",
      lastSeenAtMs: null,
      latencyMs: null,
      statusMessage: "",
      canCreate: true,
      canRemove: false,
      freshness: "fresh",
      spaces: [],
      remoteMachines: [],
    },
  ],
});

const sidebarInbox = signal<SidebarInboxSliceVm>({
  connected: initialKind !== "noCore",
  inboxCollapsed: false,
  needsYouCount: 0,
  hasFallback: false,
  fallback: [],
  groups: [],
  entries: [],
  approvals: [],
  handoff: null,
});

const computerSnap = signal<ComputerSnapshot>({
  servicePhase: { loading: "starting", noCore: "offline", noTerminals: "running" }[initialKind],
  startupRecovery: false,
  canUpdateComputer: false,
  incompatibleDaemonVersion: "",
  actionError: "",
  actionInFlight: false,
  daemonHolder: "desktop",
  daemonPid: 0,
  transportBannerVisible: false,
  plannedRestartInFlight: false,
  corePhase: initialKind === "noCore" ? "not_found" : "connected",
  coreSocket: "~/.local/state/herdr/core.sock",
  coreSourceKind: "scanned",
  coreCount: 0,
  directoryFreshness: "fresh",
  powerState: "idle",
  inputAllowed: initialKind !== "noCore",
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
  loginItemIssue: "none",
  startedHidden: false,
  windowOpen: true,
  trayStatus: initialKind === "noCore" ? "Offline" : "Online",
  directoryEventCount: 0,
  revision: 1,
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
        snapshot={shellSnap}
        windowChrome={windowChrome}
        sidebarSpaces={sidebarSpaces}
        sidebarInbox={sidebarInbox}
        computerSnapshot={computerSnap}
      />
    )}
  </Window>
));
