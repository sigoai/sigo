import { mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { SigoShortcuts } from "sigo-native";

import { Scroll } from "../ui/index.ts";
import { DesktopShortcutsBootstrap } from "./DesktopShortcutsBootstrap.tsx";
import { KeyboardSettingsView } from "./KeyboardSettingsView.tsx";

const shortcuts = await SigoShortcuts.snapshot();
await SigoShortcuts.setSettingsState(true, "keyboard");

mount(() => (
  <Window id="keyboard-settings-fixture" title="Keyboard Settings Fixture">
    {() => (
      <View class="flex-1">
        <DesktopShortcutsBootstrap shortcuts={shortcuts} />
        <Scroll testID="keyboard-fixture-scroll" class="flex-1">
          <KeyboardSettingsView shortcuts={shortcuts} />
        </Scroll>
      </View>
    )}
  </Window>
));
