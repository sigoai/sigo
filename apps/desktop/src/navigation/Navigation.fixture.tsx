import { mount, setColorScheme, signal, Storage, Text, View } from "nsh";
import type { WaitingSliceVm, WebSurfaceSnapshot } from "sigo-native";

import { makeSettingsAccountSnap } from "../settings/settings-account-fixture-data.ts";
import {
  makeFixturePageSurface,
  makeFixtureSidebarInbox,
  makeFixtureSidebarSpaces,
  makeFixtureWaiting,
  makeFixtureWebSurface,
} from "../shell/fixture-snapshots.ts";
import { makeFixtureBotsSlice, FIXTURE_NOW } from "../sidebar/bots-fixture-data.ts";
import { DeskSidebar } from "../sidebar/DeskSidebar.tsx";
import { Navigation } from "./Navigation.tsx";
import { placeOfRoute } from "./places.ts";

const theme = (await Storage.getItem("sigo_fixture_theme")) === "dark" ? "dark" : "light";
setColorScheme(theme);

const signedIn = signal(true);
const empty = signal(false);
const deviceWaiting = signal(false);
const waiting = signal<WaitingSliceVm>({
  ...makeFixtureWaiting({ bots: 1, terminals: 2 }),
  things: [
    {
      key: "bot_question/env-local/bot-iris/q1",
      since: 1,
      place: "bots",
      name: "Iris",
      agent: "",
      bot: { environmentId: "env-local", botId: "bot-iris" },
    },
  ],
});
const surface = signal<WebSurfaceSnapshot>(makeFixtureWebSurface(theme));
const did = signal("");

const account = () => ({
  ...makeSettingsAccountSnap(signedIn()),
  accountName: signedIn() ? "Zoe" : "",
});
const bots = () =>
  signedIn()
    ? makeFixtureBotsSlice(empty() ? "empty" : "populated", "shared", { explainersAvailable: true })
    : makeFixtureBotsSlice("signedOut");

/** A page of the Web surface comes to the front, by a click or by a step inside the page. */
function show(route: string, tabId: string) {
  const { openTabs, placePages } = surface();
  const tab = { tabId, route, title: "", active: true, rightPanel: { kind: "none" } as const };
  surface.set(
    makeFixturePageSurface(route, {
      activeTabId: tabId,
      openTabs: [...openTabs.filter((one) => one.tabId !== tabId), tab],
      placePages: { ...placePages, [placeOfRoute(route)]: route },
    }),
  );
}

const actions = {
  openPage: (tabId: string, route: string) => {
    did.set(`open ${tabId} ${route}`);
    show(route, tabId);
  },
  selectPage: (tabId: string) => {
    did.set(`select ${tabId}`);
    const tab = surface().openTabs.find((one) => one.tabId === tabId);
    if (tab) show(tab.route, tabId);
  },
  showTerminals: () => {
    did.set("terminals");
    surface.set({ ...surface(), presentation: { kind: "workbench" } });
  },
  openSettings: (section?: string) => did.set(`settings ${section ?? ""}`),
  signOut: () => did.set("sign out"),
};

// The navigation and the lists beside it, over a stand-in for the Web surface that keeps its page.
mount(() => (
  <View class="flex-1 flex-row bg-surface-ground">
    <Navigation
      waiting={waiting}
      bots={bots}
      webSurface={surface}
      account={account}
      computerNotice={() => false}
      deviceWaiting={deviceWaiting}
      actions={actions}
    />
    <View class="w-[232px] h-full px-2.5 pt-[52px] pb-2.5">
      <DeskSidebar
        spaces={makeFixtureSidebarSpaces}
        inbox={makeFixtureSidebarInbox}
        bots={bots}
        waiting={waiting}
        webSurface={surface}
        stageMode={() => (surface().presentation.kind === "page" ? "webSurface" : "workbench")}
        nowMs={FIXTURE_NOW}
        onOpenNewTerminal={() => {}}
        actions={actions}
      />
    </View>
    <View class="flex-1 pl-4 pt-4 gap-1">
      <Text testID="did" accessible accessibilityLabel={`Did: ${did()}`}>
        {did()}
      </Text>
      <Text testID="step" onPress={() => show("/?workspaces=ws-crit&document=d1", "workspaces")}>
        Step to a document
      </Text>
      <Text
        testID="more-waits"
        onPress={() => waiting.set(makeFixtureWaiting({ bots: 12, workspaces: 1 }))}
      >
        More waits
      </Text>
      <Text testID="device" onPress={() => deviceWaiting.set(true)}>
        Device waits
      </Text>
      <Text testID="no-bots" onPress={() => empty.set(true)}>
        No Bots
      </Text>
      <Text testID="sign-out" onPress={() => signedIn.set(false)}>
        Signed out
      </Text>
    </View>
  </View>
));
