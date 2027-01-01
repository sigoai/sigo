import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import { Button } from "../ui/index.ts";
import { DevicesSettingsPage } from "./DevicesSettingsPage.tsx";
import {
  createDevicesFixture,
  type DevicesFixtureOptions,
  makeDevelopmentComputersFixture,
  makeListedTwiceFixture,
  makeNotInAccountFixture,
  makeOtherComputersFixture,
  makeUpdateByFixture,
} from "./owner-devices-fixture-data.ts";
import { readFixtureBoot, SettingsFixtureFrame } from "./settings-fixture-frame.tsx";

export const FIXTURE_BOARD = "DeskDevices";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { platform: "desktop", view: "devices", requireApproval: "false", removal: "none" },
  { platform: "desktop", view: "devices", requireApproval: "true", removal: "none" },
  { platform: "desktop", view: "newDevice", requireApproval: "false", removal: "none" },
  { platform: "desktop", view: "development", requireApproval: "false", removal: "none" },
  { platform: "desktop", view: "updateBy", requireApproval: "false", removal: "none" },
  { platform: "desktop", view: "listedTwice", requireApproval: "false", removal: "none" },
  { platform: "desktop", view: "notInAccount", requireApproval: "false", removal: "none" },
] as const;

const REPLACEMENTS = ["failed", "changed", "full", "replacing"] as const;
const REMOVALS = ["failed", "linkChanged", "pending", "removing"] as const;

const { state, theme } = await readFixtureBoot();
const removal = REMOVALS.find((name) => name === state["removal"]);
const replace = REPLACEMENTS.find((name) => name === state["replace"]);
const options: DevicesFixtureOptions = {
  approval: state["requireApproval"] === "true",
  newDevice: state["view"] === "newDevice",
  unreachable: state["unreachable"] === "true",
  ...(removal !== undefined && { removal }),
  ...(replace !== undefined && { replace }),
  ...(state["view"] === "updateBy" && { computers: makeUpdateByFixture() }),
  ...(state["view"] === "listedTwice" && { computers: makeListedTwiceFixture() }),
  ...(state["view"] === "notInAccount" && {
    computers: makeNotInAccountFixture(state["other"] === "gone"),
  }),
  ...(state["view"] === "development" && { computers: makeDevelopmentComputersFixture() }),
  ...(state["computers"] === "other" && { computers: makeOtherComputersFixture() }),
};
const devices = createDevicesFixture(options);
const opened = signal("");

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} defaultSize={FIXTURE_SIZE} title="DeskDevices Fixture">
    {() => (
      <>
        <SettingsFixtureFrame
          section="devices"
          theme={theme}
          signedIn
          page={() => (
            <DevicesSettingsPage
              computers={devices.computers}
              source={devices.source}
              computerActions={devices.computerActions}
              onNavigateSection={(section) => opened.set(section)}
            />
          )}
        />
        <View class="absolute left-4 bottom-4 flex-row items-center gap-2">
          <Button size="sm" label="Refuse decisions" onPress={() => devices.accept(false)} />
          <Button size="sm" label="Reconnect" onPress={devices.reconnect} />
          <Text testID="fixture-calls" class="text-fg-subtle">
            {() => `Calls: ${devices.calls().join(" ")} Opened: ${opened()}`}
          </Text>
        </View>
      </>
    )}
  </Window>
));
