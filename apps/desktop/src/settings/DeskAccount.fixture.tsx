import { mount, signal, Text } from "nsh";
import { Window } from "nsh/desktop";
import type { AccountSnapshot } from "sigo-native";

import { AccountSettingsPage } from "./AccountSettingsPage.tsx";
import { createDevicesFixture } from "./owner-devices-fixture-data.ts";
import { makeSettingsAccountSnap } from "./settings-account-fixture-data.ts";
import { readFixtureBoot, SettingsFixtureFrame } from "./settings-fixture-frame.tsx";

export const FIXTURE_BOARD = "DeskAccount";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { platform: "desktop", account: "signedIn", selfHost: "false", notice: "none" },
  { platform: "desktop", account: "signedIn", selfHost: "true", notice: "none" },
  { platform: "desktop", account: "signedIn", selfHost: "false", notice: "newDevice" },
  { platform: "desktop", account: "signedOut", selfHost: "false", notice: "none" },
  { platform: "desktop", account: "signingIn", selfHost: "false", notice: "none" },
  { platform: "desktop", account: "failed", selfHost: "false", notice: "none" },
  { platform: "desktop", account: "cliLinked", selfHost: "false", notice: "none" },
] as const;

const { state, theme } = await readFixtureBoot();
const signedIn = (state["account"] ?? "signedIn") === "signedIn";

function snapshot(): AccountSnapshot {
  const base = {
    ...makeSettingsAccountSnap(signedIn),
    ...(state["selfHost"] === "true" && { official: false, serverHost: "sigo.example.com" }),
  };
  switch (state["account"]) {
    case "signingIn":
      return { ...base, phase: "signingIn" };
    case "failed":
      return { ...base, phase: "failed", failureCode: "sign_in_failed" };
    case "cliLinked":
      return { ...base, linkedNoticeAccount: "zio-314" };
    default:
      return base;
  }
}

const account = signal(snapshot());
const devices = createDevicesFixture({ newDevice: state["notice"] === "newDevice" });
const opened = signal("");

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} defaultSize={FIXTURE_SIZE} title="DeskAccount Fixture">
    {() => (
      <>
        <SettingsFixtureFrame
          section="account"
          theme={theme}
          signedIn={signedIn}
          page={() => (
            <AccountSettingsPage
              account={account}
              computers={devices.computers}
              devices={devices.source}
              summary={() => Promise.resolve({ plan: "Pro", tokens: 4 })}
              onNavigateSection={(section) => opened.set(section)}
            />
          )}
        />
        <Text testID="fixture-calls" class="absolute left-4 bottom-4 text-fg-subtle">
          {() => `Calls: ${devices.calls().join(" ")} Opened: ${opened()}`}
        </Text>
      </>
    )}
  </Window>
));
