import { mount, signal, View } from "nsh";
import { Window } from "nsh/desktop";
import type { UpdaterSnapshot, UpdateState } from "sigo-native";

import { makeFixtureUpdaterSnapshot } from "../shell/computer-fixtures.ts";
import { Button, ToastViewport } from "../ui/index.ts";
import { UpdateNotices, UpdateStandingNotice } from "./UpdateNotices.tsx";
import { UpdateStatusRow } from "./UpdateStatusRow.tsx";

const version = "0.2.0";
const updater = signal(makeFixtureUpdaterSnapshot("0.1.0"));
const focused = signal(true);

const put = (change: Partial<UpdaterSnapshot>) => updater.set({ ...updater(), ...change });
const enter =
  (state: UpdateState, announce = false) =>
  () =>
    put({ state, announce });

const STEPS: Readonly<Record<string, () => void>> = {
  Focus: () => focused.set(!focused()),
  Updated: () => put({ justUpdated: true, currentVersion: version }),
  Current: enter({ kind: "upToDate", confirmed: true }),
  Checking: enter({ kind: "checking" }),
  Offer: enter({ kind: "available", version, selfInstall: true }, true),
  Page: enter({ kind: "available", version, selfInstall: false }),
  Download10: enter({ kind: "downloading", version, percent: 10 }),
  Download60: enter({ kind: "downloading", version, percent: 60 }),
  Prepare: enter({ kind: "preparing", version }),
  Ready: enter({ kind: "ready", version }, true),
  Unsynced: () => put({ unsyncedChanges: 3 }),
  UnsyncedOne: () => put({ unsyncedChanges: 1 }),
  Wait: () => put({ restartWaits: true }),
  Stopped: () => put({ restartWaits: false, unsyncedChanges: 3, syncStopped: true }),
  Restarting: enter({ kind: "restarting", version }),
  FailCheck: enter({ kind: "failed", step: "check" }),
  FailInstall: enter({ kind: "failed", step: "install" }),
  Require: () => put({ requiredVersion: version }),
};

function Fixture() {
  return (
    <View class="flex-1 bg-surface-ground">
      <View class="flex-row flex-wrap gap-2 p-2">
        {Object.entries(STEPS).map(([name, onPress]) => (
          <Button label={name} onPress={onPress} />
        ))}
      </View>
      <UpdateStatusRow updater={updater} />
      <UpdateNotices updater={updater} mainWindowFocused={focused} />
      <UpdateStandingNotice updater={updater} />
      <ToastViewport />
    </View>
  );
}

mount(() => <Window id="main">{Fixture}</Window>);
