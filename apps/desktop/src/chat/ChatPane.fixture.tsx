import { mount, signal, Text, View } from "nsh";

import { ChatPane } from "./ChatPane.tsx";
import { PaneViewToggle } from "./PaneViewToggle.tsx";
import type { ConversationSnapshotVm, PaneViewMode } from "./types.ts";

const CONNECTED_SNAPSHOT: ConversationSnapshotVm = {
  version: 1,
  status: "connected",
  conversationId: "conv-fixture-1",
  terminalLabel: "claude (t1)",
  agentName: "Claude Code",
  rows: [
    {
      id: "u1",
      kind: "message",
      role: "user",
      title: "You",
      what: "",
      text: "Refactor chat.rs and run tests.",
      output: "",
      file: null,
      diffPatch: null,
      diffAdded: 0,
      diffRemoved: 0,
      toolKind: null,
      status: "done",
      streaming: false,
      exitCode: null,
      durationMs: null,
      failedCount: 0,
      groupedTools: [],
      planTasks: [],
    },
    {
      id: "group:tc1",
      kind: "tool_group",
      role: "tool",
      title: "Ran 1 command, read 1 file",
      what: "",
      text: "",
      output: "",
      file: null,
      diffPatch: null,
      diffAdded: 0,
      diffRemoved: 0,
      toolKind: null,
      status: "done",
      streaming: false,
      exitCode: null,
      durationMs: null,
      failedCount: 0,
      groupedTools: [
        {
          id: "tc1",
          toolUseId: "tu1",
          toolKind: "command",
          name: "Bash",
          title: "Ran · cargo test",
          what: "cargo test",
          text: "cargo test",
          output: "ok",
          file: null,
          diffPatch: null,
          diffAdded: 0,
          diffRemoved: 0,
          status: "done",
          exitCode: 0,
          lineCount: 1,
          durationMs: 120,
        },
        {
          id: "tc2",
          toolUseId: "tu2",
          toolKind: "file",
          name: "Read",
          title: "Read · src/chat.rs",
          what: "src/chat.rs",
          text: "",
          output: "",
          file: "src/chat.rs",
          diffPatch: null,
          diffAdded: 0,
          diffRemoved: 0,
          status: "done",
          exitCode: null,
          lineCount: 10,
          durationMs: 15,
        },
      ],
      planTasks: [],
    },
    {
      id: "a1",
      kind: "message",
      role: "assistant",
      title: "Claude Code",
      what: "",
      text: "Updated `src/chat.rs` cleanly.",
      output: "",
      file: null,
      diffPatch: null,
      diffAdded: 0,
      diffRemoved: 0,
      toolKind: null,
      status: "done",
      streaming: false,
      exitCode: null,
      durationMs: null,
      failedCount: 0,
      groupedTools: [],
      planTasks: [],
    },
  ],
  activePermission: {
    entryId: "inbox:1:200",
    source: "inbox",
    header: "Waiting for reply",
    question: "Allow cargo test?",
    command: "cargo test --locked",
    diffPatch: null,
    options: [
      { label: "1. Yes", description: "Allow once", keys: ["1"] },
      { label: "2. No", description: "Deny", keys: ["2"] },
    ],
    escapeKey: "esc",
    multiple: false,
    settled: false,
    settledLabel: null,
  },
  activePlan: [],
  configOptions: [
    {
      id: "model",
      name: "Model",
      category: null,
      value: "sonnet",
      label: "Sonnet",
      note: "For this session only",
      more: null,
      choices: [
        { value: "sonnet", name: "Sonnet", description: "Fast and capable", danger: false },
        { value: "opus", name: "Opus", description: "Most capable", danger: false },
      ],
    },
  ],
  commands: [],
  composerState: "needs_permission",
  draftConflict: "unsent terminal line",
  unavailableReason: null,
  unavailableMessage: null,
  needsTerminalReason: "trust_dialog",
  needsTerminalMessage: "The agent is asking to trust this folder. Open in terminal to confirm.",
  lastError: null,
  streaming: false,
  hasOlder: false,
  loadingOlder: false,
  reopenCount: 0,
  stats: {
    totalEvents: 5,
    snapshotsPublished: 1,
    rowCount: 3,
    hasCodeBlock: false,
    hasDiff: false,
    hasPermission: true,
  },
};

const UNAVAILABLE_SNAPSHOT: ConversationSnapshotVm = {
  ...CONNECTED_SNAPSHOT,
  version: 2,
  status: "unavailable",
  rows: [],
  activePermission: null,
  draftConflict: null,
  needsTerminalReason: null,
  needsTerminalMessage: null,
  unavailableReason: "codex_daemon_mode",
  unavailableMessage:
    "Codex is running in shared daemon mode; start Codex with --no-daemon for Chat. The terminal still works.",
  composerState: "unavailable",
};

const viewMode = signal<PaneViewMode>("chat");
const activeSnapshot = signal<ConversationSnapshotVm>(CONNECTED_SNAPSHOT);

mount(() => (
  <View class="flex-1 gap-2 p-2">
    <View class="flex-row items-center justify-between gap-2">
      <PaneViewToggle
        paneId="pane-fixture"
        mode={viewMode}
        theme={() => "dark"}
        onChange={(next) => viewMode.set(next)}
      />
      <View
        role="button"
        onPress={() =>
          activeSnapshot.set(
            activeSnapshot().status === "unavailable" ? CONNECTED_SNAPSHOT : UNAVAILABLE_SNAPSHOT,
          )
        }
      >
        <Text>Toggle unavailable</Text>
      </View>
    </View>
    <View class="relative flex-1">
      <View
        style={{
          visibility: viewMode() === "terminal" ? "visible" : "hidden",
          pointerEvents: viewMode() === "terminal" ? "auto" : "none",
        }}
      >
        <Text>Terminal view active</Text>
      </View>
      <View
        class="absolute inset-0 flex-1"
        style={{
          visibility: viewMode() === "chat" ? "visible" : "hidden",
          pointerEvents: viewMode() === "chat" ? "auto" : "none",
        }}
      >
        <ChatPane
          paneId="pane-fixture"
          terminalId={() => "t1"}
          active={() => viewMode() === "chat"}
          theme={() => "dark"}
          fontSizePx={() => 14}
          onSwitchToTerminal={() => viewMode.set("terminal")}
          fixtureSnapshot={activeSnapshot}
        />
      </View>
    </View>
  </View>
));
