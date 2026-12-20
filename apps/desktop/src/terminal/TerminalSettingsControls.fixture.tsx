import { mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { SigoShell } from "sigo-native";

import { TerminalSettingsControls } from "./font_settings/TerminalSettingsControls.tsx";

const snapshot = await SigoShell.snapshot();

mount(() => (
  <Window id="terminal-settings-fixture" title="Terminal Settings Fixture">
    {() => (
      <View class="flex-1 flex-col gap-2 p-4">
        <TerminalSettingsControls snapshot={snapshot} />
      </View>
    )}
  </Window>
));
