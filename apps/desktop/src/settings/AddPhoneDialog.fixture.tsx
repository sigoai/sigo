import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type { AccountSnapshot } from "sigo-native";

import { Button } from "../ui/index.ts";
import { AddPhoneDialog, type AddPhonePhase } from "./index.ts";

/**
 * Screenshot & component fixture for `DeskAddPhone` (`docs/design/DeskAddPhone.dc.html`,
 * `DP-039`, SIGO-1119).
 */
export const FIXTURE_BOARD = "DeskAddPhone";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [{ state: "waiting" }, { state: "connected" }] as const;

async function readPhase(): Promise<AddPhonePhase> {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    if (!raw) return "waiting";
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return parsed["state"] === "connected" ? "connected" : "waiting";
  } catch {
    return "waiting";
  }
}

const phase = await readPhase();
const compact = (await Storage.getItem("sigo_fixture_compact")) === "true";
const initiallyClosed = (await Storage.getItem("sigo_fixture_closed")) === "true";
const open = signal(!initiallyClosed);
const account = signal<AccountSnapshot>({
  phase: "signedIn",
  serviceOrigin: "https://api.sigo.ai",
  serverHost: "api.sigo.ai",
  official: true,
  accountId: "acc-1",
  accountName: "alex-chen",
  accountEmail: "alex@sigo.ai",
  provider: "GitHub",
  failureCode: "",
  linkedNoticeServer: "",
  linkedNoticeAccount: "",
  credentialSource: "keychain",
  canManagePersonalAccessTokens: true,
  serviceSwitchError: "",
  relayOrigin: "https://relay.sigo.ai",
  hasCachedJwt: true,
  jwtExpiresAtMs: Date.now() + 3600_000,
  hasPendingConfirmation: false,
  confirmId: 0,
  confirmActionKind: "",
  confirmTitle: "",
  confirmMessage: "",
  confirmTarget: "",
  confirmLabel: "",
  confirmCancelLabel: "",
  confirmDestructive: false,
  revision: 1,
});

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
        <AddPhoneDialog
          open={open}
          onOpenChange={(next) => open.set(next)}
          account={account}
          initialPhase={phase}
          connectedDeviceName="iPhone 17 Pro"
        />
      </View>
    )}
  </Window>
));
