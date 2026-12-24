import { mount, signal, Text, View } from "nsh";

import { ChatPane } from "./ChatPane.tsx";

// The live pane over whatever `SigoChat` the test supplies, with a switch between its two views.
const chatShown = signal(true);

mount(() => (
  <View class="flex-1 bg-surface-pane">
    <View role="button" onPress={() => chatShown.set(!chatShown())}>
      <Text>Switch view</Text>
    </View>
    <View class="flex-1" style={{ visibility: chatShown() ? "visible" : "hidden" }}>
      <ChatPane
        paneId="pane-usage"
        terminal={() => ({ environmentId: "local", coreId: "core", terminalId: "t1" })}
        active={chatShown}
        theme={() => "dark"}
        fontSizePx={() => 15}
        onSwitchToTerminal={() => chatShown.set(false)}
      />
    </View>
  </View>
));
