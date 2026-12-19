import { mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { SigoLayout, SigoShortcuts } from "sigo-native";

import { DesktopShortcutsBootstrap } from "../shortcuts/DesktopShortcutsBootstrap.tsx";
import { CommandPaletteOverlay } from "./CommandPaletteOverlay.tsx";

const shortcuts = await SigoShortcuts.snapshot();
const layout = await SigoLayout.snapshot();
await SigoShortcuts.openPalette("", "pane-1");

mount(() => (
  <Window id="palette-fixture" title="Palette Fixture">
    {() => (
      <View class="flex-1">
        <DesktopShortcutsBootstrap shortcuts={shortcuts} layout={layout} />
        <CommandPaletteOverlay shortcuts={shortcuts} layout={layout} />
      </View>
    )}
  </Window>
));
