import { mount, signal, Storage } from "nsh";
import { Window } from "nsh/desktop";
import { type ComputerSnapshot, SigoShortcuts, type UpdaterSnapshot } from "sigo-native";

import { SettingsWindow } from "../settings/index.ts";
import {
  makeFixtureComputerSnapshot,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
} from "../shell/fixture-snapshots.ts";
import { DesktopShortcutsBootstrap } from "../shortcuts/index.ts";
import { StartupRecoveryView } from "./StartupRecoveryView.tsx";

const state = await Storage.getItem("recoveryState");
const versionMismatch =
  state === "updateDesktop" || state === "updateComputer" || state === "external";
const computer = signal<ComputerSnapshot>({
  ...makeFixtureComputerSnapshot(),
  servicePhase: state === "external" ? "updateComputer" : state || "startFailed",
  startupRecovery: true,
  canUpdateComputer: state === "updateComputer",
  startupFailureCount: versionMismatch ? 0 : 4,
  startupFailureVersion: "0.4.0",
  startupFailureMessage: "Could not open the database.",
  startupFailureCode: "store_corrupt",
  startupFailureAtMs: Date.parse("2026-12-17T06:02:00Z"),
});
const updater = signal<UpdaterSnapshot>({
  state: "upToDate",
  currentVersion: "0.4.0",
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
});
await SigoShortcuts.setSettingsState(true, "general");
await SigoShortcuts.setSettingsState(false, "");
const shortcuts = await SigoShortcuts.snapshot();
const snapshot = signal(makeFixtureShellSnapshot(false));
const layout = signal(makeFixtureLayoutSnapshot("dark", false, false, false));
const theme = signal<"dark" | "light">("dark");

mount(() => (
  <>
    <DesktopShortcutsBootstrap shortcuts={shortcuts} layout={layout} />
    <Window
      id="main"
      defaultSize={{ width: 1280, height: 900 }}
      titleBar={{ style: "hidden", height: 44 }}
    >
      <StartupRecoveryView snapshot={computer} updaterSnapshot={updater} />
    </Window>
    <SettingsWindow
      theme={theme}
      snapshot={snapshot}
      layout={layout}
      shortcuts={shortcuts}
      computerSnapshot={computer}
      updaterSnapshot={updater}
    />
  </>
));
