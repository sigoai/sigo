import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  createConnectorsSource,
  makeConnectorsBots,
  makeConnectorsComputers,
  MINI,
} from "./connectors-fixture-data.ts";
import { ConnectorsSettingsPage } from "./index.ts";
import { makeSettingsAccountSnap } from "./settings-account-fixture-data.ts";
import { readFixtureBoot, SettingsFixtureFrame } from "./settings-fixture-frame.tsx";

export const FIXTURE_BOARD = "DeskConnectors";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 1120 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { platform: "desktop", view: "list" },
  { platform: "desktop", view: "broken" },
  { platform: "desktop", view: "empty" },
  { platform: "desktop", view: "loading" },
  { platform: "desktop", view: "slow" },
  { platform: "desktop", view: "error" },
  { platform: "desktop", view: "disconnect" },
  { platform: "desktop", view: "disconnecting" },
  { platform: "desktop", view: "disconnectUnused" },
  { platform: "desktop", view: "notConfirmed" },
] as const;

const { state, theme } = await readFixtureBoot();
const view = typeof state["view"] === "string" ? state["view"] : "list";
const signedIn = state["signedIn"] !== "false";
const asking = {
  disconnect: "linear",
  disconnecting: "linear",
  notConfirmed: "linear",
  disconnectUnused: "vercel",
}[view];

const calls = signal<readonly string[]>([]);
const record = (call: string) => calls.set([...calls(), call]);
const miniOnline = signal(true);
/** It went offline after it had answered once, so its rows are there. */
const listed = (environmentId: string) => {
  if (view === "broken" && environmentId === MINI) miniOnline.set(false);
};
const source = createConnectorsSource(view, record, listed);
const account = signal(makeSettingsAccountSnap(signedIn));
const bots = signal(makeConnectorsBots());

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} defaultSize={FIXTURE_SIZE} title="DeskConnectors Fixture">
    {() => (
      <>
        <SettingsFixtureFrame
          section="connectors"
          theme={theme}
          signedIn={signedIn}
          tall
          page={() => (
            <ConnectorsSettingsPage
              account={account}
              computers={() => makeConnectorsComputers(miniOnline())}
              sidebarBots={bots}
              source={source}
              onOpenPage={(tabId, route) => record(`open:${tabId}:${route}`)}
              onNavigateSection={(section) => record(`section:${section}`)}
              initial={{
                slow: view === "slow",
                ...(asking !== undefined && { asking }),
                confirmed: view === "disconnecting" || view === "notConfirmed",
              }}
            />
          )}
        />
        <View class="absolute left-4 bottom-4 flex-row items-center gap-2">
          <Text
            testID="fixture-mini"
            role="button"
            class="text-fg-subtle"
            onPress={() => miniOnline.set(!miniOnline())}
          >
            Toggle Mac mini
          </Text>
          <Text testID="fixture-calls" class="text-fg-subtle">
            {() => `Calls: ${calls().join(" ")}`}
          </Text>
        </View>
      </>
    )}
  </Window>
));
