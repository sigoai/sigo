import { mount, signal, View } from "nsh";
import { Window } from "nsh/desktop";
import type { ComputerSnapshot, HostService, LoginItemIssue } from "sigo-native";

import {
  makeFixtureComputerSnapshot,
  makeFixtureUpdaterSnapshot,
} from "../shell/fixture-snapshots.ts";
import { ComputerServiceCard } from "./ComputerServiceCard.tsx";
import { readFixtureState } from "./fixture-state.ts";

/** This computer at the top of General (`DeskComputerService.dc.html`). */
export const FIXTURE_BOARD = "DeskComputerService";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 512, height: 137 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { state: "running", login: "chosen" },
  { state: "running", login: "needsApproval" },
  { state: "running", login: "turnOnFailed" },
  { state: "running", login: "turnOffFailed" },
  { state: "running", login: "legacyItemKept" },
  { state: "offline", login: "chosen" },
  { state: "starting", login: "chosen" },
  { state: "attention", login: "chosen" },
  { state: "startFailed", login: "chosen" },
  { state: "updateDesktop", login: "chosen" },
  { state: "updating" },
  { state: "updateFailed" },
  { state: "blocked" },
] as const;

const SERVICES: Readonly<Record<string, HostService>> = {
  running: { kind: "running" },
  offline: { kind: "turnedOff" },
  starting: { kind: "starting" },
  attention: { kind: "unreachable", lostAtMs: Date.now() - 12 * 60_000 - 1 },
  startFailed: { kind: "startFailed", attempts: 4, damaged: false, details: "store_corrupt" },
  updateDesktop: { kind: "updateDesktop" },
  updating: { kind: "updating" },
  updateFailed: { kind: "updateFailed", terminalsOpen: true, details: "It timed out." },
  blocked: { kind: "blocked", terminalsOpen: false },
};

const { state, login } = await readFixtureState({ state: "running", login: "chosen" });
const service = SERVICES[state];
if (!service) throw new Error(`Unknown fixture state: ${state}`);
const loginItemIssue = (login === "chosen" ? "none" : login) as LoginItemIssue;
const snapshot = signal<ComputerSnapshot>({
  ...makeFixtureComputerSnapshot(),
  service,
  login: {
    ...makeFixtureComputerSnapshot().login,
    loginItemIssue,
    openAtLogin: login === "chosen" || login === "turnOffFailed",
  },
});
const updater = signal(makeFixtureUpdaterSnapshot());

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} defaultSize={FIXTURE_SIZE} titleBar={{ style: "hidden" }}>
    <View class="flex-col w-full h-full bg-surface-pane">
      <ComputerServiceCard snapshot={snapshot} updaterSnapshot={updater} />
    </View>
  </Window>
));
