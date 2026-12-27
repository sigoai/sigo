import { mount, signal, Storage } from "nsh";
import { Window } from "nsh/desktop";
import { type ComputerSnapshot, type HostService, SigoShortcuts } from "sigo-native";

import { DesktopShell } from "../DesktopShell.tsx";
import { SettingsWindow } from "../settings/index.ts";
import {
  fixtureShellSignals,
  makeFixtureComputerSnapshot,
  makeFixtureLayoutSnapshot,
  makeFixtureShellSnapshot,
  makeFixtureUpdaterSnapshot,
} from "../shell/fixture-snapshots.ts";
import { DesktopShortcutsBootstrap } from "../shortcuts/index.ts";
import { readFixtureState } from "./fixture-state.ts";

/** The main window while this computer cannot show its terminals (`DeskComputerOffline.dc.html`). */
export const FIXTURE_BOARD = "DeskComputerOffline";
export const FIXTURE_WINDOW_ID = "main";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { state: "offline" },
  { state: "startFailed" },
  { state: "updating" },
  { state: "updateFailed" },
  { state: "blocked" },
  { state: "updateDesktop" },
] as const;

const SERVICES: Readonly<Record<string, HostService>> = {
  offline: { kind: "turnedOff" },
  startFailed: {
    kind: "startFailed",
    attempts: 4,
    damaged: false,
    details: "Sigo 0.4.0 | Could not open the database. | store_corrupt",
  },
  damaged: { kind: "startFailed", attempts: 0, damaged: true, details: "" },
  updating: { kind: "updating" },
  updateFailed: {
    kind: "updateFailed",
    terminalsOpen: false,
    details: "The new version did not start.",
  },
  blocked: { kind: "blocked", terminalsOpen: false },
  updateDesktop: { kind: "updateDesktop" },
};
const { state } = await readFixtureState({ state: "startFailed" });
const service = SERVICES[state];
if (!service) throw new Error(`Unknown fixture state: ${state}`);

const boardTheme = (await Storage.getItem("sigo_fixture_theme")) === "light" ? "light" : "dark";
const computer = signal<ComputerSnapshot>({ ...makeFixtureComputerSnapshot(), service });
const updater = signal(makeFixtureUpdaterSnapshot());
await SigoShortcuts.setSettingsState(true, "general");
await SigoShortcuts.setSettingsState(false, "");
const shortcuts = await SigoShortcuts.snapshot();
const snapshot = signal(makeFixtureShellSnapshot(false));
const layout = signal(makeFixtureLayoutSnapshot(boardTheme, false, false));
const theme = signal<"dark" | "light">(boardTheme);

mount(() => (
  <>
    <DesktopShortcutsBootstrap shortcuts={shortcuts} layout={layout} />
    <Window
      id={FIXTURE_WINDOW_ID}
      defaultSize={FIXTURE_SIZE}
      titleBar={{ style: "hidden", height: 60, controlsOffset: { x: 18, y: 23 } }}
    >
      <DesktopShell
        snapshot={fixtureShellSignals(snapshot)}
        computerSnapshot={computer}
        updaterSnapshot={updater}
      />
    </Window>
    <SettingsWindow
      theme={theme}
      snapshot={fixtureShellSignals(snapshot)}
      layout={layout}
      shortcuts={shortcuts}
      computerSnapshot={computer}
      updaterSnapshot={updater}
    />
  </>
));
