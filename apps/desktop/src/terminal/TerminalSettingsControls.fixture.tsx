import { mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { SigoShell } from "sigo-native";

import {
  TerminalKeySettings,
  TerminalTextSettings,
} from "./font_settings/TerminalSettingsControls.tsx";

const snapshot = await SigoShell.snapshot();

mount(() => (
  <Window id="terminal-settings-fixture" title="Terminal Settings Fixture">
    {() => (
      <View class="flex-1 flex-col gap-2 p-4">
        <TerminalTextSettings snapshot={snapshot} theme={() => "dark"} />
        <TerminalKeySettings snapshot={snapshot} />
      </View>
    )}
  </Window>
));
