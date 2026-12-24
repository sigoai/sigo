import { mount, signal, Text, View } from "nsh";

import { ChatPane } from "./ChatPane.tsx";
import type { ChatRowVm, ConversationSnapshotVm, PaneViewMode } from "./types.ts";

function row(partial: Partial<ChatRowVm> & { id: string }): ChatRowVm {
  return {
    kind: "message",
    role: "assistant",
    title: "",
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
    groupedTools: [],
    planTasks: [],
    ...partial,
  };
}

const DIFF_PATCH = [
  "--- a/apps/desktop/src/chat/ChatPane.tsx",
  "+++ b/apps/desktop/src/chat/ChatPane.tsx",
  "@@ -10,4 +10,5 @@",
  "-  const mode = 'normal';",
  "+  const mode = signal('normal');",
].join("\n");

const INITIAL_ROWS: readonly ChatRowVm[] = [
  row({ id: "div1", kind: "divider", role: "system", title: "New conversation · 10:12" }),
  row({
    id: "u1",
    role: "user",
    title: "You",
    text: "Refactor chat.rs and run tests.",
    timestamp: "10:12",
  }),
  row({
    id: "th1",
    kind: "thinking",
    toolKind: "thinking",
    title: "Thought for 8s",
    text: "Inspecting chat.rs and checking how tool groups fold in Normal view.",
    durationMs: 8000,
  }),
  row({
    id: "group:tc1",
    kind: "tool_group",
    role: "tool",
    title: "Ran 1 command, read 1 file",
    failedCount: 1,
    groupedTools: [
      {
        id: "tc1",
        toolUseId: "tu1",
        toolKind: "command",
        name: "Bash",
        title: "Ran · cargo test",
        what: "cargo test",
        text: "cargo test",
        output: "test result: ok",
        file: null,
        diffPatch: null,
        diffAdded: 0,
        diffRemoved: 0,
        status: "failed",
        exitCode: 1,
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
  }),
  row({
    id: "a1",
    title: "Claude Code",
    text: "Updated `src/chat.rs` cleanly.",
    timestamp: "10:15",
    workedDuration: "3m 10s",
  }),
];

const CONNECTED_SNAPSHOT: ConversationSnapshotVm = {
  version: 1,
  status: "connected",
  conversationId: "conv-fixture-1",
  terminalLabel: "claude (t1)",
  agentName: "Claude Code",
  rows: INITIAL_ROWS,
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
  activeApproval: null,
  activePlan: [
    { key: "p1", text: "Refactor ChatRowView", activeLabel: null, status: "completed" },
    {
      key: "p2",
      text: "Verify streaming GC pause",
      activeLabel: "Verifying streaming GC pause",
      status: "in_progress",
    },
  ],
  backgroundItems: [
    {
      id: "bg1",
      name: "Explore",
      desc: "Audit transcript schema",
      meta: "2m 10s",
      latest: "Read types.rs",
      status: "running",
    },
    {
      id: "bg2",
      name: "Command",
      desc: "Run pnpm check",
      meta: "Finished",
      latest: "pnpm check",
      status: "done",
    },
    {
      id: "bg3",
      name: "Monitor",
      desc: "Watch gallery build",
      meta: "30s",
      latest: "pnpm design:check",
      status: "running",
    },
    {
      id: "bg4",
      name: "Review",
      desc: "Standards review",
      meta: "18s",
      latest: "oxlint",
      status: "running",
    },
  ],
  changedFiles: [
    {
      name: "ChatPane.tsx",
      dir: "apps/desktop/src/chat",
      path: "apps/desktop/src/chat/ChatPane.tsx",
      added: 18,
      removed: 4,
      diffPatch: DIFF_PATCH,
    },
  ],
  liveActivity: {
    step: "Reading chat-thread.tsx",
    elapsedLabel: "1m 02s",
    agentCount: 2,
    calls: [
      { id: "lc1", verb: "Read", what: "apps/desktop/src/chat/ChatPane.tsx" },
      { id: "lc2", verb: "Started", what: "Explore · Audit transcript", background: true },
    ],
  },
  queuedMessages: [{ id: "q1", text: "Also add a CHANGELOG entry when you're done." }],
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
  commands: [
    { name: "/review", description: "Review current changes", terminal: false, hint: null },
  ],
  skills: [
    { name: "$playwright", description: "Drive browser tests", terminal: false, hint: null },
  ],
  fileCandidates: ["apps/desktop/src/chat/ChatPane.tsx"],
  context: { folderName: "sigo", folderPath: "~/repos/sigoai/sigo", branch: "feat/sigo-1108" },
  composerState: "needs_permission",
  draftConflict: "unsent terminal line",
  unavailableReason: null,
  unavailableMessage: null,
  needsTerminalReason: "trust_dialog",
  needsTerminalMessage: "The agent is asking to trust this folder. Open in terminal to confirm.",
  lastError: null,
  streaming: false,
  hasOlder: true,
  loadingOlder: true,
  reopenCount: 0,
  stats: {
    totalEvents: 5,
    snapshotsPublished: 1,
    rowCount: INITIAL_ROWS.length,
    hasCodeBlock: false,
    hasDiff: true,
    hasPermission: true,
  },
};

const UNAVAILABLE_SNAPSHOT: ConversationSnapshotVm = {
  ...CONNECTED_SNAPSHOT,
  version: 2,
  status: "unavailable",
  rows: [],
  activePermission: null,
  activeApproval: null,
  draftConflict: null,
  needsTerminalReason: null,
  needsTerminalMessage: null,
  unavailableReason: "codex_daemon_mode",
  unavailableMessage:
    "Codex is running in shared daemon mode; start Codex with --no-daemon for Chat. The terminal still works.",
  composerState: "unavailable",
};

const APPROVAL_SNAPSHOT: ConversationSnapshotVm = {
  ...CONNECTED_SNAPSHOT,
  version: 3,
  activePermission: null,
  activeApproval: {
    id: "op-99",
    environmentId: "local",
    action: "Restart Computer service",
    agent: "Claude Code",
    fromComputer: "MacBook Pro",
    targetComputer: "Build Server",
    state: "pending",
    decidedBy: null,
  },
};

const NOT_STARTED_SNAPSHOT: ConversationSnapshotVm = {
  ...CONNECTED_SNAPSHOT,
  version: 4,
  status: "not_started",
  rows: [],
  activePermission: null,
  activeApproval: null,
  activePlan: [],
  backgroundItems: [],
  changedFiles: [],
  liveActivity: null,
  queuedMessages: [],
  draftConflict: null,
  needsTerminalMessage: null,
  loadingOlder: false,
};

const ERROR_SNAPSHOT: ConversationSnapshotVm = {
  ...CONNECTED_SNAPSHOT,
  version: 5,
  status: "error",
  rows: [],
  activePermission: null,
  activeApproval: null,
  lastError: "ENOENT: transcript file not found",
};

const LOADING_SNAPSHOT: ConversationSnapshotVm = {
  ...CONNECTED_SNAPSHOT,
  version: 6,
  status: "loading",
  rows: [],
  activePermission: null,
  activeApproval: null,
};

const viewMode = signal<PaneViewMode>("chat");
const activeSnapshot = signal<ConversationSnapshotVm>(CONNECTED_SNAPSHOT);
const lastOpenedFile = signal("");
const streamSeq = signal(0);

mount(() => (
  <View class="flex-1 gap-2 p-2">
    <View class="flex-row flex-wrap items-center justify-between gap-2">
      <View role="button" onPress={() => viewMode.set(viewMode() === "chat" ? "terminal" : "chat")}>
        <Text>Switch view</Text>
      </View>
      <View class="flex-row flex-wrap items-center gap-1.5">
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
        <View role="button" onPress={() => activeSnapshot.set(APPROVAL_SNAPSHOT)}>
          <Text>Show approval</Text>
        </View>
        <View role="button" onPress={() => activeSnapshot.set(NOT_STARTED_SNAPSHOT)}>
          <Text>Show notStarted</Text>
        </View>
        <View role="button" onPress={() => activeSnapshot.set(ERROR_SNAPSHOT)}>
          <Text>Show error</Text>
        </View>
        <View role="button" onPress={() => activeSnapshot.set(LOADING_SNAPSHOT)}>
          <Text>Show loading</Text>
        </View>
        <View
          role="button"
          onPress={() => {
            const next = streamSeq() + 1;
            streamSeq.set(next);
            const cur = activeSnapshot();
            const updatedRows = cur.rows.map((r) =>
              r.id === "a1" ? { ...r, text: `${r.text} chunk-${next}` } : r,
            );
            activeSnapshot.set({ ...cur, version: cur.version + 1, rows: updatedRows });
          }}
        >
          <Text>Stream chunk</Text>
        </View>
      </View>
    </View>
    {() =>
      lastOpenedFile().length > 0 ? (
        <Text testID="fixture-opened-file">{`Opened: ${lastOpenedFile()}`}</Text>
      ) : null
    }
    <View class="relative flex-1 overflow-hidden">
      <View
        style={{
          visibility: viewMode() === "terminal" ? "visible" : "hidden",
          pointerEvents: viewMode() === "terminal" ? "auto" : "none",
        }}
      >
        <Text>Terminal view active</Text>
      </View>
      <View
        class="absolute inset-0 flex-1 bg-surface-pane"
        style={{
          visibility: viewMode() === "chat" ? "visible" : "hidden",
          pointerEvents: viewMode() === "chat" ? "auto" : "none",
        }}
      >
        <ChatPane
          paneId="pane-fixture"
          terminal={() => ({ environmentId: "local", coreId: "core", terminalId: "t1" })}
          active={() => viewMode() === "chat"}
          theme={() => "dark"}
          fontSizePx={() => 15}
          onSwitchToTerminal={() => viewMode.set("terminal")}
          onOpenFile={(path) => lastOpenedFile.set(path)}
          fixtureSnapshot={activeSnapshot}
          initialJumpToLatest
        />
      </View>
    </View>
  </View>
));
