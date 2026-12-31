import { mount, setColorScheme, signal, Storage, Text, View } from "nsh";
import type { UpdaterSnapshot, UpdateState } from "sigo-native";

import { makeFixtureUpdaterSnapshot } from "../shell/computer-fixtures.ts";
import { makeFixtureSidebarSpaces } from "../shell/fixture-snapshots.ts";
import { Button } from "../ui/index.ts";
import { makeFixtureBotsSlice } from "./bots-fixture-data.ts";
import { DeskSidebar } from "./DeskSidebar.tsx";

setColorScheme((await Storage.getItem("sigo_fixture_theme")) === "dark" ? "dark" : "light");

const version = "0.2.0";
const updater = signal(makeFixtureUpdaterSnapshot("0.1.0"));
const signedIn = signal(true);
const last = signal("none");

const put = (change: Partial<UpdaterSnapshot>) => updater.set({ ...updater(), ...change });
const enter = (state: UpdateState) => () => put({ state });

const STEPS: Readonly<Record<string, () => void>> = {
  Current: enter({ kind: "upToDate", confirmed: true }),
  Checking: enter({ kind: "checking" }),
  Offer: enter({ kind: "available", version, selfInstall: true }),
  Page: enter({ kind: "available", version, selfInstall: false }),
  Download10: enter({ kind: "downloading", version, percent: 10 }),
  Download45: enter({ kind: "downloading", version, percent: 45 }),
  Prepare: enter({ kind: "preparing", version }),
  Ready: enter({ kind: "ready", version }),
  Restarting: enter({ kind: "restarting", version }),
  FailCheck: enter({ kind: "failed", step: "check" }),
  FailDownload: enter({ kind: "failed", step: "download" }),
  FailInstall: enter({ kind: "failed", step: "install" }),
  ByHand: () => put({ autoCheck: false }),
  Wait: () => put({ unsyncedChanges: 3, restartWaits: true }),
  Require: () => put({ requiredVersion: version }),
  Off: () => put({ disabled: true }),
  SignOut: () => signedIn.set(false),
};

// The sidebar over an updater that the test moves from step to step.
mount(() => (
  <View class="flex-1 flex-row bg-surface-ground">
    <View class="w-[264px] px-2.5 pb-2.5">
      <DeskSidebar
        spaces={makeFixtureSidebarSpaces}
        bots={() =>
          makeFixtureBotsSlice(signedIn() ? "populated" : "signedOut", "solo", false, false, false)
        }
        stageMode={() => "workbench"}
        updater={updater}
        onOpenNewTerminal={() => {}}
        actions={{
          runUpdate: (action) => last.set(`run ${action}`),
          openSettings: (section) => last.set(`settings ${section}`),
        }}
      />
    </View>
    <View class="flex-1 flex-row flex-wrap content-start gap-2 p-2">
      {Object.entries(STEPS).map(([name, onPress]) => (
        <Button label={name} onPress={onPress} />
      ))}
      <Text>{() => `Last: ${last()}`}</Text>
    </View>
  </View>
));
