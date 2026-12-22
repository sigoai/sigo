import { mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { SigoShortcuts } from "sigo-native";

import { Scroll } from "../ui/index.ts";
import { DesktopShortcutsBootstrap } from "./DesktopShortcutsBootstrap.tsx";
import { KeyboardPageMenu } from "./KeyboardPageMenu.tsx";
import { KeyboardSettingsView } from "./KeyboardSettingsView.tsx";

const shortcuts = await SigoShortcuts.snapshot();
await SigoShortcuts.setSettingsState(true, "keyboard");

mount(() => (
  <Window id="keyboard-settings-fixture" title="Keyboard Settings Fixture">
    {() => (
      <View class="flex-1">
        <DesktopShortcutsBootstrap shortcuts={shortcuts} />
        <View class="flex-row justify-end px-10">
          <KeyboardPageMenu shortcuts={shortcuts} />
        </View>
        <Scroll testID="keyboard-fixture-scroll" class="flex-1">
          <View class="w-full px-10">
            <KeyboardSettingsView shortcuts={shortcuts} />
          </View>
        </Scroll>
      </View>
    )}
  </Window>
));
