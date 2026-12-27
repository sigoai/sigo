import type { KeyboardPreferences } from "@sigo/keymap";
import { mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { SigoShortcuts } from "sigo-native";

import { Button, Scroll } from "../ui/index.ts";
import { DesktopShortcutsBootstrap } from "./DesktopShortcutsBootstrap.tsx";
import { KeyboardPageMenu } from "./KeyboardPageMenu.tsx";
import { KeyboardSettingsView } from "./KeyboardSettingsView.tsx";
import { DEFAULT_DESKTOP_KEYBOARD_PREFERENCES, desktopPreferences } from "./nsh-keymap.ts";

const shortcuts = await SigoShortcuts.snapshot();
await SigoShortcuts.setSettingsState(true, "keyboard");

/** Stands in for keys a headless run cannot record. */
function saveKeys(bindings: KeyboardPreferences["bindings"]) {
  void SigoShortcuts.savePreferences(
    desktopPreferences({ ...DEFAULT_DESKTOP_KEYBOARD_PREFERENCES, bindings }),
  );
}

mount(() => (
  <Window id="keyboard-settings-fixture" title="Keyboard Settings Fixture">
    {() => (
      <View class="flex-1">
        <DesktopShortcutsBootstrap shortcuts={shortcuts} />
        <View class="flex-row justify-end px-10">
          <Button
            testID="fixture-rebind-word-left"
            size="sm"
            label="Rebind word"
            onPress={() =>
              saveKeys([
                {
                  action: "word-left",
                  scope: "terminal",
                  kind: "bind",
                  trigger: { kind: "character", key: "u", modifiers: ["Shift", "Meta"] },
                },
              ])
            }
          />
          <Button
            testID="fixture-share-word-left"
            size="sm"
            label="Share word key"
            onPress={() =>
              saveKeys([
                {
                  action: "rename-pane",
                  scope: "workbench",
                  kind: "bind",
                  trigger: { kind: "named", key: "ArrowLeft", modifiers: ["Alt"] },
                },
              ])
            }
          />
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
