import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type { PhonePairingSnapshot } from "sigo-native";

import { Button } from "../ui/index.ts";
import { AddPhoneDialog } from "./index.ts";

/**
 * Screenshot & component fixture for `DeskAddPhone` (`docs/design/DeskAddPhone.dc.html`,
 * `DP-039`, SIGO-1119).
 */
export const FIXTURE_BOARD = "DeskAddPhone";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { state: "waiting" },
  { state: "connected" },
  { state: "approval" },
] as const;

const target = { account: "alex-chen", service: "api.sigo.sh", computer: "Studio Mac" };
async function readPhase(): Promise<string | undefined> {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    const parsed: unknown = raw ? JSON.parse(raw) : undefined;
    const state =
      parsed && typeof parsed === "object" && "state" in parsed ? parsed.state : undefined;
    return typeof state === "string" ? state : undefined;
  } catch {
    return undefined;
  }
}

const phase = await readPhase();
const compact = (await Storage.getItem("sigo_fixture_compact")) === "true";
const initiallyClosed = (await Storage.getItem("sigo_fixture_closed")) === "true";
const open = signal(!initiallyClosed);
const waiting: PhonePairingSnapshot = {
  phase: "waiting",
  target,
  // Fixture drawing used only for layout. The native encoder is independently tested.
  modules: Array.from({ length: 21 }, (_, y) =>
    Array.from({ length: 21 }, (_, x) => ((x * 13 + y * 17) % 7 < 3 ? "1" : "0")).join(""),
  ),
  expiresAtMs: Date.now() + 292_000,
};
const approval: PhonePairingSnapshot = {
  phase: "pending",
  target,
  deviceId: "fixture-device",
  deviceName: "iPhone 17 Pro",
  code: "ABCD-EFGH",
  expiresAtMs: Date.now() + 292_000,
};
const snapshot = signal<PhonePairingSnapshot>(
  phase === "connected"
    ? { phase: "added", target, deviceName: "iPhone 17 Pro" }
    : phase === "approval"
      ? approval
      : phase === "reconnecting"
        ? { phase: "reconnecting", target, approvalPending: true, retryAvailable: true }
        : phase === "ready"
          ? { phase: "ready", target }
          : phase === "expired"
            ? { phase: "expired", target }
            : waiting,
);
const pairing = {
  snapshot,
  approvePhone: async (id: string, code: string, expires: number) => {
    const current = snapshot();
    if (
      current.phase !== "pending" ||
      id !== current.deviceId ||
      code !== current.code ||
      expires !== current.expiresAtMs
    )
      return false;
    snapshot.set({ phase: "added", target, deviceName: current.deviceName });
    return true;
  },
  refresh: () => snapshot.set({ phase: "ready", target }),
  retryStatus: () => snapshot.set(approval),
  createCode: () => snapshot.set(waiting),
  linkComputer: () => snapshot.set({ phase: "ready", target }),
};

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    defaultSize={compact ? { width: 640, height: 420 } : FIXTURE_SIZE}
    title="DeskAddPhone Fixture"
  >
    {() => (
      <View testID="desk-add-phone-fixture-window" class="relative flex-1 bg-surface-ground">
        {initiallyClosed ? (
          <Button
            label="Open Add phone"
            testID="desk-add-phone-fixture-trigger"
            onPress={() => open.set(true)}
          />
        ) : null}
        <AddPhoneDialog open={open} onOpenChange={(next) => open.set(next)} pairing={pairing} />
      </View>
    )}
  </Window>
));
