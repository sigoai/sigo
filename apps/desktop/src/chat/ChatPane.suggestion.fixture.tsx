import { mount, signal, Text, View } from "nsh";

import { ChatPane } from "./ChatPane.tsx";
import {
  type ConversationSnapshotVm,
  parseConversationSnapshot,
  reconcileChatRows,
} from "./types.ts";

interface Change {
  readonly state?: string;
  readonly rows?: readonly string[];
  readonly reopenCount?: number;
  readonly commands?: readonly object[];
}

/** What a button does to the conversation, as the native side would report it. */
const CHANGES: Readonly<Record<string, Change>> = {
  "Agent works": { state: "streaming" },
  "Agent asks": { state: "needs_permission" },
  "Agent is free": { state: "ready" },
  "New entry": { rows: ["The build is fixed", "The tests pass"] },
  Reconnect: { reopenCount: 1 },
  "Commands arrive": {
    commands: [{ name: "review", description: "Review", terminal: false, hint: null }],
  },
};

let current: Required<Change> = {
  state: "ready",
  rows: ["The build is fixed"],
  reopenCount: 0,
  commands: [],
};
let version = 0;

function nextSnapshot(
  change: Change,
  previous?: ConversationSnapshotVm,
): ConversationSnapshotVm | undefined {
  current = { ...current, ...change };
  version += 1;
  const next = parseConversationSnapshot(
    JSON.stringify({
      version,
      status: "connected",
      agentName: "Claude Code",
      suggestsNextMessage: true,
      composerState: current.state,
      streaming: current.state === "streaming",
      reopenCount: current.reopenCount,
      commands: current.commands,
      rows: current.rows.map((text, index) => ({
        id: `a${index}`,
        kind: "message",
        role: "assistant",
        text,
      })),
    }),
  );
  return next && { ...next, rows: reconcileChatRows(previous?.rows ?? [], next.rows) };
}

const conversation = signal(nextSnapshot({}));
const chatShown = signal(true);

mount(() => (
  <View class="flex-1 bg-surface-pane">
    <View class="flex-row">
      <View role="button" onPress={() => chatShown.set(!chatShown())}>
        <Text>Switch view</Text>
      </View>
      {Object.entries(CHANGES).map(([name, change]) => (
        <View role="button" onPress={() => conversation.set(nextSnapshot(change, conversation()))}>
          <Text>{name}</Text>
        </View>
      ))}
    </View>
    <View class="flex-1" style={{ visibility: chatShown() ? "visible" : "hidden" }}>
      <ChatPane
        paneId="pane-suggestion"
        terminal={() => ({ environmentId: "local", coreId: "core", terminalId: "t1" })}
        active={chatShown}
        theme={() => "dark"}
        fontSizePx={() => 15}
        onSwitchToTerminal={() => chatShown.set(false)}
        fixtureSnapshot={conversation}
      />
    </View>
  </View>
));
