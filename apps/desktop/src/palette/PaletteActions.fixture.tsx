import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import {
  type ComputerFoldVm,
  type SidebarSpaceSliceVm,
  type SidebarSpacesSliceVm,
  SigoShortcuts,
} from "sigo-native";

import { makeFixtureLayoutSnapshot, makeFixtureSidebarSpaces } from "../shell/fixture-snapshots.ts";
import { DeskSidebar } from "../sidebar/index.ts";
import { Button } from "../ui/index.ts";
import { fallbackPaneSliceFromLegacy } from "../workbench/chrome/pane-chrome-model.ts";
import { PaneChrome } from "../workbench/chrome/PaneChrome.tsx";
import { CommandPaletteOverlay } from "./CommandPaletteOverlay.tsx";
import { ROW_ACTIONS_PROJECTION } from "./palette-fixture-row-actions.ts";

const activeId = (await Storage.getItem("palette_row")) ?? "";
const shortcuts = await SigoShortcuts.snapshot();

const [here] = makeFixtureSidebarSpaces().computers;
if (!here) throw new Error("the fixture has this computer");
const onMini = (space: SidebarSpaceSliceVm): SidebarSpaceSliceVm => ({
  ...space,
  environmentId: "env-mini",
  coreId: "core-mini",
  spaceId: "sp-mini",
  displayName: "media",
  folder: "/srv/media",
  checkoutPath: null,
  branch: null,
  active: false,
});
const spaces = signal<SidebarSpacesSliceVm>({
  ...makeFixtureSidebarSpaces(),
  computers: [
    here,
    {
      ...here,
      environmentId: "env-mini",
      name: "Mac mini",
      isSelf: false,
      spaces: here.spaces.map(onMini),
    },
  ],
});
const folds = signal<readonly ComputerFoldVm[]>([]);
const layout = signal({
  ...makeFixtureLayoutSnapshot("dark", false, true),
  focusedPaneId: "p1",
});
const paneSlice = signal({
  ...fallbackPaneSliceFromLegacy("p2", undefined, undefined),
  terminalId: "t2",
  title: "pnpm dev",
  visible: true,
  focused: false,
});

// The palette beside the sidebar and a pane it acts on. The buttons deliver what the native side
// publishes after it answers.
mount(() => (
  <Window id="palette-actions" title="Palette actions" defaultSize={{ width: 1200, height: 800 }}>
    {() => (
      <View class="relative flex-1 flex-row bg-surface-ground">
        <View class="w-[264px] px-2.5">
          <DeskSidebar
            spaces={spaces}
            computerFolds={folds}
            actions={{
              setComputerOpen: (environmentId, open) => folds.set([{ environmentId, open }]),
            }}
            stageMode={() => "workbench"}
            onOpenNewTerminal={() => {}}
            skipNativePopup
          />
        </View>
        <View class="flex-1 flex-col">
          <PaneChrome paneId="p2" layout={layout} paneSlice={paneSlice} skipNativeMenuPopup />
        </View>
        <CommandPaletteOverlay
          shortcuts={shortcuts}
          layout={layout}
          sidebarSpaces={spaces}
          fixtureOpen
          fixtureProjection={ROW_ACTIONS_PROJECTION}
          fixtureActiveId={activeId}
        />
        <View class="absolute right-0 bottom-0 z-50 flex-row">
          <Button
            testID="btn-space-in-front"
            label="Space in front"
            onPress={() =>
              spaces.set({
                ...spaces(),
                activeEnvironmentId: "env-mini",
                activeCoreId: "core-mini",
                activeSpaceId: "sp-mini",
              })
            }
          />
          <Button
            testID="btn-pane-in-front"
            label="Pane in front"
            onPress={() => paneSlice.set({ ...paneSlice(), focused: true })}
          />
        </View>
      </View>
    )}
  </Window>
));
