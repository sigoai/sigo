import { mount, signal, Text, View } from "nsh";
import type { SidebarSpacesSliceVm } from "sigo-native";

import {
  makeFixtureInboxEntry,
  makeFixturePageSurface,
  makeFixtureSidebarInbox,
  makeFixtureSidebarSpaces,
  makeFixtureWebSurface,
} from "../shell/fixture-snapshots.ts";
import { makeFixtureBotsSlice } from "./bots-fixture-data.ts";
import { DeskSidebar } from "./DeskSidebar.tsx";

// This computer and the Mini, whose agent waits. The fixture stands in for the native filter.
const slice = makeFixtureSidebarSpaces();
const [self] = slice.computers;
const [space] = self?.spaces ?? [];
if (!self || !space) throw new Error("The fixture has no Space");
const on = (environmentId: string, name: string, isSelf: boolean) => ({
  ...self,
  environmentId,
  name,
  isSelf,
  spaces: [{ ...space, environmentId, displayName: `Space on ${name}`, terminals: [] }],
});
const spaces = signal<SidebarSpacesSliceVm>({
  ...slice,
  signedIn: true,
  shownEnvironmentId: "local",
  computers: [on("local", "Studio", true), on("mini", "Mini", false)],
});
const show = (shownEnvironmentId: string | null) => spaces.set({ ...spaces(), shownEnvironmentId });
const inbox = makeFixtureSidebarInbox({
  entries: [
    makeFixtureInboxEntry({
      environmentId: "mini",
      coreId: space.coreId,
      terminalId: "t1",
      title: "Agent on Mini",
      state: "Needs you",
    }),
  ],
});

const surface = signal(makeFixtureWebSurface("light"));

mount(() => (
  <View class="w-[232px] flex-1 px-2.5 bg-surface-ground">
    <DeskSidebar
      spaces={spaces}
      inbox={() => inbox}
      bots={() => makeFixtureBotsSlice("populated")}
      webSurface={surface}
      stageMode={() => "workbench"}
      onOpenNewTerminal={() => {}}
      actions={{
        showComputer: show,
        showAllComputers: () => show(null),
        setComputerOpen: () => {},
      }}
    />
    <Text
      testID="open-bots"
      onPress={() => surface.set(makeFixturePageSurface("/?bot=bot-iris&env=env-local"))}
    >
      Open Bots
    </Text>
  </View>
));
