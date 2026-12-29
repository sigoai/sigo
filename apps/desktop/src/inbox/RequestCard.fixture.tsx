import { keymap, mount, signal, View } from "nsh";
import type { SidebarInboxSliceVm, WaitingSliceVm } from "sigo-native";

import {
  makeFixtureApproval,
  makeFixtureSidebarInbox,
  makeFixtureWaiting,
  makeWaitingDevice,
} from "../shell/fixture-snapshots.ts";
import { Button } from "../ui/index.ts";
import { showRequest } from "./request-card.ts";
import { RequestCardHost } from "./RequestCard.tsx";

const ENVIRONMENT = "mini";
const answering = [{ environmentId: ENVIRONMENT, inbox: true }];
const device = makeWaitingDevice({ environmentId: ENVIRONMENT, computerName: "Mini" });
const operation = makeFixtureApproval({
  id: "op",
  environmentId: ENVIRONMENT,
  computerName: "Mini",
  terminalId: "",
});

const asks: WaitingSliceVm = { ...makeFixtureWaiting(), things: [device], answering };
const nothing: WaitingSliceVm = { ...makeFixtureWaiting(), answering };
const waiting = signal(asks);
const inbox = signal<SidebarInboxSliceVm>(makeFixtureSidebarInbox({ approvals: [operation] }));
const signedIn = signal(true);

const answered = (approved: boolean): WaitingSliceVm => ({
  ...nothing,
  answeredDevices: [{ environmentId: ENVIRONMENT, deviceId: "tablet", approved }],
});
const steps: Readonly<Record<string, () => void>> = {
  "show-device": () => showRequest({ kind: "device", environmentId: ENVIRONMENT, id: "tablet" }),
  "show-operation": () => showRequest({ kind: "operation", environmentId: ENVIRONMENT, id: "op" }),
  "sign-out": () => signedIn.set(false),
};
// What the computers say while the card is open, which nothing behind it can be pressed for.
const said: Readonly<Record<string, () => void>> = {
  "ctrl+alt+x": () => {
    waiting.set(makeFixtureWaiting());
    inbox.set(makeFixtureSidebarInbox());
  },
  "ctrl+alt+c": () => {
    inbox.set(makeFixtureSidebarInbox({ approvals: [operation] }));
    waiting.set(asks);
  },
  "ctrl+alt+g": () => {
    inbox.set(makeFixtureSidebarInbox());
    waiting.set(nothing);
  },
  "ctrl+alt+n": () =>
    waiting.set({
      ...asks,
      things: [
        makeWaitingDevice({ environmentId: ENVIRONMENT, computerName: "Mini", code: "9999-9999" }),
      ],
    }),
  "ctrl+alt+a": () => waiting.set(answered(true)),
  "ctrl+alt+d": () => waiting.set(answered(false)),
};
for (const [keys, run] of Object.entries(said)) {
  keymap.bind(keys, run, { when: "always", overFocused: true });
}

mount(() => (
  <View class="flex-1 bg-surface-ground">
    <View class="flex-row flex-wrap gap-1">
      {Object.entries(steps).map(([id, run]) => (
        <Button testID={id} size="sm" label={id} onPress={run} />
      ))}
    </View>
    <RequestCardHost
      waiting={waiting}
      inbox={inbox}
      isThisComputer={() => false}
      signedIn={signedIn}
      onSignIn={() => {}}
    />
  </View>
));
