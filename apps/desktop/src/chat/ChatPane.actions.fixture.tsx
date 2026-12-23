import { mount, signal, Storage, Text, View } from "nsh";

import { makeFixtureSidebarInbox } from "../shell/fixture-snapshots.ts";
import { ToastViewport } from "../ui/index.ts";
import { ChatPane } from "./ChatPane.tsx";

// State of an approval that the agent asks for, if any.
const approvalState = (await Storage.getItem("sigo_fixture_approval")) ?? "";
const inbox = makeFixtureSidebarInbox({
  approvals: approvalState
    ? [
        {
          id: "op-1",
          environmentId: "local",
          coreId: "core",
          terminalId: "t1",
          action: "Restart Computer service",
          agent: "Claude Code",
          computerName: "MacBook Pro",
          computerOffline: false,
          createdAt: 0,
          expiresAt: 0,
          explainer: null,
          origin: "MacBook Pro",
          target: "Build Server",
          state: approvalState,
          decidedBy: null,
        },
      ]
    : [],
});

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
      fixtureInbox={() => inbox}
      onSwitchToTerminal={() => terminalShown.set(true)}
    />
    <ToastViewport />
  </View>
));
