import { mount, signal, Text, View } from "nsh";

import { ToastViewport } from "../ui/index.ts";
import { ChatPane } from "./ChatPane.tsx";

// The live pane over whatever `SigoChat` the test supplies: no fixture snapshot.
const terminalShown = signal(false);

mount(() => (
  <View class="flex-1 bg-surface-pane">
    {() => (terminalShown() ? <Text>Terminal view active</Text> : null)}
    <ChatPane
      paneId="pane-live"
      terminal={() => ({ environmentId: "local", coreId: "core", terminalId: "t1" })}
      active={() => true}
      theme={() => "dark"}
      fontSizePx={() => 15}
      onSwitchToTerminal={() => terminalShown.set(true)}
    />
    <ToastViewport />
  </View>
));
