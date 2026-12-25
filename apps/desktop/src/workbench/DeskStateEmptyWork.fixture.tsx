import { mount, signal, Storage } from "nsh";
import { Window } from "nsh/desktop";
import type {
  ComputerSnapshot,
  ShellSnapshot,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  SidebarSpaceSliceVm,
  WindowChromeSliceVm,
} from "sigo-native";

import { DesktopShell } from "../DesktopShell.tsx";
import { makeFixtureFilesRailSlice } from "../files/files-fixture-data.ts";
import { DeskStateEmptyWorkView, type EmptyWorkKind } from "../shell/DeskStateEmptyWorkView.tsx";
import {
  makeFixtureLayoutSnapshot,
  makeFixtureSidebarChrome,
  makeFixtureSidebarSpaces,
} from "../shell/fixture-snapshots.ts";
import { makeFixtureTabBar } from "../shell/fixture-tabs.ts";
import { makeFixtureBotsSlice } from "../sidebar/bots-fixture-data.ts";

/**
 * Component-state matrix fixture for `DeskStateEmptyWork` (`docs/design/DeskStateEmptyWork.dc.html`).
 *
 * Renders the real persistent `DesktopShell` with `DeskStateEmptyWorkView` in the Main Stage.
 * Captured via `nsh test --target macos` using `app.window("fixture").screenshot()` (see
 * `apps/desktop/scripts/capture-fixtures.mjs`).
 */
export const FIXTURE_BOARD = "DeskStateEmptyWork";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { kind: "loading" },
  { kind: "loadingLong" },
  { kind: "noCore" },
  { kind: "noSpace" },
  { kind: "emptySpace" },
] as const;

const KINDS: readonly EmptyWorkKind[] = FIXTURE_STATES.map(({ kind }) => kind);

async function readFixtureKind(): Promise<EmptyWorkKind> {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    if (!raw) return "loading";
    const parsed = JSON.parse(raw) as { kind?: unknown };
    return KINDS.find((kind) => kind === parsed.kind) ?? "loading";
  } catch {
    // Fall back to default state when fixture storage is absent or malformed.
    return "loading";
  }
}

const initialKind = await readFixtureKind();
const inSpace = initialKind === "emptySpace";
/** The core is there and has said what runs. */
const isReady = initialKind === "noSpace" || inSpace;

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
  connectionState: isReady ? "connected" : "disconnected",
  environmentId: "local",
  daemonPid: 0,
  terminalFontFamily: "JetBrains Mono",
  terminalFontSizePx: 13,
  terminalOptionAsAlt: "false",
  terminalColorScheme: "theme",
  terminalCopyOnSelect: false,
  secureKeyboardEntry: false,
  secureKeyboardEntryManual: false,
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
  connectionState: isReady ? "connected" : "disconnected",
  directoryFreshness: "fresh",
  viewerPresence: "",
  reducedMotion: true,
  signedIn: false,
  themePreference: "system",
  theme: "dark",
  density: "comfortable",
});

const emptySpace: SidebarSpaceSliceVm = {
  ...makeFixtureSidebarSpaces().computers[0]!.spaces[0]!,
  tabCount: 0,
  highestAgentState: "",
};

const sidebarSpaces = signal<SidebarSpacesSliceVm>({
  signedIn: false,
  activeEnvironmentId: "local",
  activeCoreId: "core-fixture",
  activeSpaceId: inSpace ? "space-1" : "",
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
      spaces: inSpace ? [emptySpace] : [],
      remoteMachines: [],
    },
  ],
});

const sidebarInbox = signal<SidebarInboxSliceVm>({
  connected: initialKind !== "noCore",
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

const computerSnap = signal<ComputerSnapshot>({
  servicePhase: initialKind === "noCore" ? "offline" : "starting",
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

const layout = signal({
  ...makeFixtureLayoutSnapshot("dark", false, inSpace),
  activeTabId: "",
  focusedPaneId: "",
  tabs: [],
  panes: [],
  stagePanes: [],
});

/** The Files card was open when Sigo closed, and its computer is away now. */
const keptFiles = (await Storage.getItem("sigo_fixture_kept_files")) !== null;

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
        sidebarBots={() => makeFixtureBotsSlice("signedOut", "off", false, false, false)}
        sidebarInbox={sidebarInbox}
        computerSnapshot={computerSnap}
        {...(keptFiles && {
          ...makeFixtureSidebarChrome({ filesRailOpen: true }),
          filesRail: () => makeFixtureFilesRailSlice("offline"),
        })}
        {...(isReady && { layout, tabBar: () => makeFixtureTabBar(0) })}
        {...(initialKind === "loadingLong" && {
          // Ten seconds are too long for a picture.
          slots: { mainStage: { emptyWork: () => <DeskStateEmptyWorkView kind="loadingLong" /> } },
        })}
      />
    )}
  </Window>
));
