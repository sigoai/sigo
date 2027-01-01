import { mount, signal, Text } from "nsh";
import { Window } from "nsh/desktop";
import type { InboxDeviceApproval, PhonePairingSnapshot } from "sigo-native";

import { type PhonePairingActions, withDeviceRequests } from "./add-phone-model.ts";
import { AddPhonePage } from "./AddPhonePage.tsx";
import { readFixtureBoot, SettingsFixtureFrame } from "./settings-fixture-frame.tsx";

export const FIXTURE_BOARD = "DeskAddPhone";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { state: "ready" },
  { state: "waiting" },
  { state: "approval" },
  { state: "connected" },
  { state: "problem" },
] as const;

const { state, theme } = await readFixtureBoot();
const target = { account: "zio-314", service: "api.sigo.sh", computer: "MacBook Pro" };
const waiting: PhonePairingSnapshot = {
  phase: "waiting",
  target,
  // Fixture drawing used only for layout. The native encoder is independently tested.
  modules: Array.from({ length: 21 }, (_, y) =>
    Array.from({ length: 21 }, (_, x) => ((x * 13 + y * 17) % 7 < 3 ? "1" : "0")).join(""),
  ),
  expiresAtMs: Date.now() + 292_000,
};
const approval = {
  phase: "pending",
  target,
  deviceId: "fixture-device",
  deviceName: "iPhone 17 Pro",
  code: "ABCD-EFGH",
  expiresAtMs: Date.now() + 292_000,
} as const satisfies PhonePairingSnapshot;
const ready: PhonePairingSnapshot = { phase: "ready", target };
const added: PhonePairingSnapshot = { phase: "added", target, deviceName: approval.deviceName };

const STATES: Readonly<Record<string, PhonePairingSnapshot>> = {
  ready,
  approval,
  connected: added,
  problem: { phase: "expired", target },
  late: { ...waiting, expiresAtMs: Date.now() - 1 },
  reconnecting: { phase: "reconnecting", target, approvalPending: true, retryAvailable: true },
};
const snapshot = signal<PhonePairingSnapshot>(STATES[String(state["state"])] ?? waiting);
const opened = signal("");
let asks = 0;

function answer(id: string, next: PhonePairingSnapshot): Promise<boolean> {
  if (snapshot().phase !== "pending" || id !== approval.deviceId) return Promise.resolve(false);
  // The first answer fails when asked to, as when the request changed on the way.
  if (state["refuse"] === "true") return Promise.resolve(false);
  snapshot.set(next);
  return Promise.resolve(true);
}

const pairing: PhonePairingActions = {
  snapshot,
  approvePhone: (id, code, expires) =>
    code === approval.code && expires === approval.expiresAtMs
      ? answer(id, added)
      : Promise.resolve(false),
  denyPhone: (id) => answer(id, { phase: "denied", target }),
  refresh: () => snapshot.set(ready),
  retryStatus: () => snapshot.set(approval),
  createCode: () => {
    // The first question of macOS is answered with Cancel when asked to.
    const cancelled = state["cancel"] === "true" && asks === 0;
    asks += 1;
    snapshot.set({ phase: "creating", target });
    snapshot.set(cancelled ? ready : waiting);
  },
  linkComputer: () => snapshot.set(ready),
};

// A phone that signed in by itself, without the code.
const signedIn: InboxDeviceApproval = {
  environmentId: "local",
  deviceId: "signed-in-device",
  name: "iPad Air",
  code: "K7QM-2XFD",
  expiresAtMs: approval.expiresAtMs,
};
const requests = signal<readonly InboxDeviceApproval[]>([]);
if (state["asks"] === "true") setTimeout(() => requests.set([signedIn]), 300);
const shown = withDeviceRequests(pairing, requests, {
  approve: (id, code) => Promise.resolve(id === signedIn.deviceId && code === signedIn.code),
  deny: (id) => Promise.resolve(id === signedIn.deviceId),
});

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} defaultSize={FIXTURE_SIZE} title="DeskAddPhone Fixture">
    {() => (
      <>
        <SettingsFixtureFrame
          section="add-phone"
          theme={theme}
          signedIn
          page={() => (
            <AddPhonePage pairing={shown} onNavigateSection={(section) => opened.set(section)} />
          )}
        />
        <Text testID="fixture-opened" class="absolute left-4 bottom-4 text-fg-subtle">
          {() => `Opened: ${opened()}`}
        </Text>
      </>
    )}
  </Window>
));
