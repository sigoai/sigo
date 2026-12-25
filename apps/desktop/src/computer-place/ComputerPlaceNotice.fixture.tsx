import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { ComputersSnapshot } from "sigo-native";

import {
  makeComputersFixture,
  makeNotInAccountFixture,
} from "../settings/owner-devices-fixture-data.ts";
import { Button, ToastViewport } from "../ui/index.ts";
import { ComputerPlaceNotice } from "./ComputerPlaceNotice.tsx";

const inAccount = makeComputersFixture();
const replaced = makeNotInAccountFixture();
const atSignIn: ComputersSnapshot = {
  ...replaced,
  conflict: replaced.conflict ? { ...replaced.conflict, replaced: false, atSignIn: true } : null,
};
/** Before the local daemon answered, the Service does not list this computer and nobody knows why. */
const starting: ComputersSnapshot = { ...replaced, conflict: null };

const computers = signal(starting);
const focused = signal(true);
const opened = signal(0);

mount(() => (
  <Window id="computer-place-fixture" title="Computer place fixture">
    {() => (
      <>
        <ComputerPlaceNotice
          computers={computers}
          mainWindowFocused={focused}
          onOpenDevices={() => opened.set(opened() + 1)}
        />
        <View class="flex-row gap-2">
          <Button label="Starting" onPress={() => computers.set(starting)} />
          <Button label="In account" onPress={() => computers.set(inAccount)} />
          <Button label="Replaced" onPress={() => computers.set({ ...replaced })} />
          <Button label="Taken at sign-in" onPress={() => computers.set({ ...atSignIn })} />
          <Button label="Focus" onPress={() => focused.set(!focused())} />
          <Text>{() => `Opened: ${opened()}`}</Text>
        </View>
        <ToastViewport />
      </>
    )}
  </Window>
));
