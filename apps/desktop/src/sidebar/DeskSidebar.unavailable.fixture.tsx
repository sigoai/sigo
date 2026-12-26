import { mount, signal, Text, View } from "nsh";
import type { SidebarBotsSliceVm } from "sigo-native";

import { makeFixtureSidebarInbox, makeFixtureSidebarSpaces } from "../shell/fixture-snapshots.ts";
import { makeFixtureBotsSlice } from "./bots-fixture-data.ts";
import { DeskSidebar } from "./DeskSidebar.tsx";

type Problem = NonNullable<SidebarBotsSliceVm["problem"]> | null;

const botsProblem = signal<Problem>("failing");
const inboxProblem = signal<Problem>(null);
const known = signal(false);
const calls = signal<readonly string[]>([]);
const call = (name: string) => () => calls.set([...calls(), name]);

mount(() => (
  <View class="w-[264px] flex-1 px-2.5 bg-surface-ground">
    <DeskSidebar
      spaces={makeFixtureSidebarSpaces}
      inbox={() => ({ ...makeFixtureSidebarInbox(), problem: inboxProblem() })}
      bots={() => ({
        ...makeFixtureBotsSlice(known() ? "populated" : "empty", "off", false, false, false),
        problem: botsProblem(),
      })}
      stageMode={() => "workbench"}
      onOpenNewTerminal={() => {}}
      skipNativePopup
      actions={{
        retryBots: call("retry Bots"),
        retryInbox: call("retry Inbox"),
        openSettings: (section) => call(`settings ${section ?? ""}`)(),
      }}
    />
    <Text testID="needs-fix" onPress={() => botsProblem.set("needsFix")}>
      Needs fix
    </Text>
    <Text testID="needs-update" onPress={() => botsProblem.set("needsUpdate")}>
      Needs update
    </Text>
    <Text testID="known" onPress={() => known.set(true)}>
      Known Bots
    </Text>
    <Text testID="works" onPress={() => botsProblem.set(null)}>
      Works
    </Text>
    <Text testID="inbox-fails" onPress={() => inboxProblem.set("failing")}>
      Inbox fails
    </Text>
    <Text testID="calls">{() => calls().join(", ")}</Text>
  </View>
));
