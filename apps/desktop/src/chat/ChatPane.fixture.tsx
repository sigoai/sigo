import { computed, keymap, mount, signal, Storage, Text, View } from "nsh";
import type { SidebarInboxSliceVm } from "sigo-native";

import { registerComponentCommand } from "../shortcuts/command-handlers.ts";
import { ToastViewport } from "../ui/index.ts";
import { chatCalls } from "./chat-session.ts";
import type { ChatRow, ChatView } from "./chat-state.ts";
import { ChatPane } from "./ChatPane.tsx";

/** What `ChatPane.test.tsx` passes in: what the computer says, one after the other. */
export interface ChatPaneFixture {
  readonly says: readonly { readonly rows: readonly ChatRow[]; readonly view: ChatView }[];
  readonly inbox?: SidebarInboxSliceVm;
}

const { says, inbox } = JSON.parse(
  (await Storage.getItem("sigo_fixture_state")) ?? '{"says":[]}',
) as ChatPaneFixture;
const at = signal(0);
const said = computed(() => says[Math.min(at(), says.length - 1)]);
const rows = () => said()?.rows ?? [];
const view = () =>
  said()?.view ?? { connection: "waiting" as const, state: null, sent: [], answeredHere: null };
const shown = signal("");
const active = signal(true);
const isLocal = signal(true);
const terminal = () => ({ environmentId: "local", coreId: "core", terminalId: "t1" });

// A press on "Go on" takes the keyboard out of the message field; this leaves it there.
keymap.bind("cmd+shift+g", () => at.update((now) => now + 1), { when: "always" });

registerComponentCommand("next-attention", () => {
  shown.set("Next one");
  return true;
});

mount(() => (
  <View class="flex-1 bg-surface-pane">
    <View class="flex-row gap-2">
      {[
        { label: "Go on", run: () => at.update((now) => now + 1) },
        { label: "Switch computer", run: () => isLocal.update((now) => !now) },
        { label: "Switch view", run: () => active.update((now) => !now) },
      ].map(({ label, run }) => (
        <View role="button" accessibilityLabel={label} onPress={run}>
          <Text>{label}</Text>
        </View>
      ))}
      <Text>{shown()}</Text>
    </View>
    <ChatPane
      paneId="p1"
      terminal={terminal}
      active={active}
      focused={() => true}
      computer={() => "MacBook Pro"}
      folder={() => "/Users/ada/code/sigo"}
      isLocal={isLocal}
      onOpenFile={(path, patch) => shown.set(`Opened ${path}${patch ? ` with ${patch}` : ""}`)}
      onViewChanges={() => shown.set("Changes")}
      // Everything that is done goes to `SigoChat`, which the test plays.
      session={{ rows, view, ...chatCalls(() => "chat-1") }}
      inbox={() => inbox}
    />
    <ToastViewport />
  </View>
));
