import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import { SigoShortcuts, type SidebarSpacesSliceVm } from "sigo-native";

import { makeFixtureSidebarSpaces } from "../shell/fixture-snapshots.ts";
import { CommandPaletteOverlay } from "./CommandPaletteOverlay.tsx";

// The palette over a sidebar that lists only this computer. The test answers `queryPalette`.
const slice = makeFixtureSidebarSpaces();
const [here] = slice.computers;
if (!here) throw new Error("the fixture has this computer");
const spaces = signal<SidebarSpacesSliceVm>({
  ...slice,
  signedIn: true,
  shownEnvironmentId: here.environmentId,
  computers: [here, { ...here, environmentId: "env-mini", name: "Mac mini", isSelf: false }],
});
const snapshot = await SigoShortcuts.snapshot();
// What native was asked to open the palette with.
const openedWith = (await Storage.getItem("sigo_fixture_query")) ?? "";
const shortcuts = () => ({ ...snapshot(), paletteQuery: openedWith });

mount(() => (
  <Window id="palette-range" title="Palette range" defaultSize={{ width: 900, height: 700 }}>
    {() => (
      <View class="relative flex-1 bg-surface-ground">
        <CommandPaletteOverlay shortcuts={shortcuts} sidebarSpaces={spaces} fixtureOpen />
      </View>
    )}
  </Window>
));
