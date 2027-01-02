import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import { SigoShortcuts } from "sigo-native";

import {
  makeFixtureLayoutSnapshot,
  makeFixtureSidebarSpaces,
  makeFixtureWebSurface,
} from "../shell/fixture-snapshots.ts";
import { Button } from "../ui/index.ts";
import { CommandPaletteOverlay } from "./CommandPaletteOverlay.tsx";
import { loadPaletteFavorites, loadPaletteMemory } from "./palette-registry.ts";
import { PaletteVisitRecorder } from "./PaletteVisitRecorder.tsx";

const native = await SigoShortcuts.snapshot();
const memory = loadPaletteMemory((await Storage.getItem("palette_memory")) ?? "");
const favorites = loadPaletteFavorites((await Storage.getItem("palette_favorites")) ?? "");
const stored = {
  paletteMemory: { ...memory, visits: [...memory.visits], choices: [...memory.choices] },
  paletteFavorites: { ...favorites, items: [...favorites.items] },
};
const shortcuts = signal({ ...native(), ...stored, palette: { open: false, actionsOpen: false } });
const base = makeFixtureLayoutSnapshot("dark", false, true);
const layout = signal({ ...base, panes: [] });
const spaces = signal({ ...makeFixtureSidebarSpaces(), activeSpaceId: "sp-1" });
const webSurface = signal({
  ...makeFixtureWebSurface("dark"),
  presentation: { kind: "workbench" as const },
});

const goTo = (activeSpaceId: string) => () => spaces.set({ ...spaces(), activeSpaceId });

// The buttons publish what the native side does when the sidebar or a shortcut moves the person.
mount(() => (
  <Window id="palette-visits" title="Palette visits" defaultSize={{ width: 600, height: 400 }}>
    {() => (
      <View class="flex-1 bg-surface-ground">
        <PaletteVisitRecorder
          shortcuts={shortcuts}
          layout={layout}
          sidebarSpaces={spaces}
          webSurface={webSurface}
          paletteIndex={() => ({ workspaces: [] })}
          signedIn={() => true}
        />
        <CommandPaletteOverlay shortcuts={shortcuts} layout={layout} />
        <Button testID="go-sp-1" label="One" onPress={goTo("sp-1")} />
        <Button testID="go-sp-2" label="Two" onPress={goTo("sp-2")} />
        <Button testID="go-sp-3" label="Three" onPress={goTo("sp-3")} />
        <Button
          testID="open-palette"
          label="Palette"
          onPress={() =>
            shortcuts.set({ ...shortcuts(), palette: { open: true, actionsOpen: false } })
          }
        />
      </View>
    )}
  </Window>
));
