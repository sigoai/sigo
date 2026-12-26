import { mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { SigoShell } from "sigo-native";

import {
  TerminalKeySettings,
  TerminalTextSettings,
} from "./font_settings/TerminalSettingsControls.tsx";

// sigo-native keeps these settings for the whole test process, so start from known values.
await SigoShell.dispatch({ type: "setTerminalFont", sizePx: 14 });
await SigoShell.dispatch({ type: "setTerminalOptionAsAlt", mode: "false" });
const snapshot = {
  window: await SigoShell.window(),
  connection: await SigoShell.connection(),
  terminal: await SigoShell.terminal(),
  panes: await SigoShell.panes(),
};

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
