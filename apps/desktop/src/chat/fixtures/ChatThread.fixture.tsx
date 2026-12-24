import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";

import { makeFixtureInboxEntry, makeFixtureSidebarInbox } from "../../shell/fixture-snapshots.ts";
import { registerComponentCommand } from "../../shortcuts/command-handlers.ts";
import type { ChatNoticeVm } from "../ChatNotice.tsx";
import { ChatPane } from "../ChatPane.tsx";
import type { ConversationSnapshotVm } from "../types.ts";
import { makeRow } from "./chat-row-fixture.ts";

export const FIXTURE_BOARD = "ChatThread";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 640, height: 620 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { requestMode: "options", status: "open", activity: "none", plan: "none" },
  { requestMode: "question", status: "open", activity: "none", plan: "none" },
  { requestMode: "terminal", status: "open", activity: "none", plan: "none" },
  { status: "open", next: "next" },
  { status: "open", next: "last" },
  { status: "loading" },
  { status: "notStarted" },
  { status: "unavailable" },
  { status: "error" },
  { status: "sent" },
  { jumpToLatest: "true" },
  { jumpToLatest: "false" },
  { loadingOlder: "true" },
  { loadingOlder: "false" },
  { activity: "agents" },
  { activity: "collapsed" },
  { status: "open", activity: "collapsed", plan: "open" },
  { status: "open", activity: "none", requestMode: "options", plan: "folded" },
  { status: "open", activity: "none", plan: "done" },
  { status: "open", activity: "agents", plan: "none" },
  { status: "open", activity: "collapsed", plan: "none" },
  { status: "open", activity: "agents", plan: "done" },
  { status: "open", notice: "none" },
  { status: "open", notice: "stop" },
  { status: "open", notice: "send" },
  { status: "open", notice: "answer" },
  { status: "open", notice: "setting" },
] as const;

const NOTICES: Readonly<Record<string, Pick<ChatNoticeVm, "title" | "body">>> = {
  stop: { title: "Stop did not take effect", body: "The agent is still working." },
  send: {
    title: "Your message may not have arrived",
    body: "Check the terminal before you send it again.",
  },
  answer: {
    title: "Your answer may not have arrived",
    body: "Check the terminal before you answer again.",
  },
  setting: {
    title: "The agent did not take that setting",
    body: "You can change it in the terminal.",
  },
};

interface ThreadState {
  readonly status: string;
  readonly requestMode: string;
  readonly activity: string;
  readonly plan: string;
  readonly notice: string;
  /** What waits after an answer: `none` was given yet, `next` somebody, `last` nobody. */
  readonly next: string;
  readonly loadingOlder: boolean;
  readonly jumpToLatest: boolean;
}

const DEFAULT_STATE: ThreadState = {
  status: "open",
  requestMode: "options",
  activity: "none",
  plan: "none",
  notice: "none",
  next: "none",
  loadingOlder: false,
  jumpToLatest: false,
};

async function readState(): Promise<ThreadState> {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    if (!raw) return DEFAULT_STATE;
    const p = JSON.parse(raw) as Record<string, unknown>;
    const word = (key: "status" | "requestMode" | "activity" | "plan" | "notice" | "next") =>
      typeof p[key] === "string" ? p[key] : DEFAULT_STATE[key];
    return {
      status: word("status"),
      requestMode: word("requestMode"),
      activity: word("activity"),
      plan: word("plan"),
      notice: word("notice"),
      next: word("next"),
      loadingOlder: p.loadingOlder === true || p.loadingOlder === "true",
      jumpToLatest: p.jumpToLatest === true || p.jumpToLatest === "true",
    };
  } catch {
    // No fixture storage.
    return DEFAULT_STATE;
  }
}

const st = await readState();
const normalizedStatus =
  st.status === "open" ? "connected" : st.status === "notStarted" ? "not_started" : st.status;

const isOpen = normalizedStatus === "connected";
const isSent = normalizedStatus === "sent";
const noticeCopy = NOTICES[st.notice];
// The agent still works after a failed Stop.
const isRunning = st.activity !== "none" || st.notice === "stop";

const snapshot: ConversationSnapshotVm = {
  version: 1,
  status: normalizedStatus,
  conversationId: "conv-thread-fixture",
  terminalLabel: "claude (t1)",
  agentName: "Claude Code",
  rows: isSent
    ? [
        makeRow({
          id: "sent-u1",
          role: "user",
          title: "You",
          text: "Why does a message I send here take a few seconds to show up?",
        }),
      ]
    : isOpen
      ? [
          makeRow({
            id: "div1",
            kind: "divider",
            role: "system",
            title: "New conversation · 10:12",
          }),
          makeRow({
            id: "u1",
            role: "user",
            title: "You",
            text: "Wrap up SIGO-13: merge the remaining sub-tickets, run check, then tick acceptance.",
          }),
          makeRow({
            id: "a1",
            title: "Claude Code",
            text: "SIGO-22 merged into the integration branch `5a993123`. Standards and Spec reviews are running in parallel.",
          }),
          makeRow({
            id: "g1",
            kind: "tool_group",
            role: "tool",
            title: "Ran 2 commands, read 3 files, edited 2 files",
          }),
          makeRow({
            id: "a2",
            title: "Claude Code",
            text: "All four sub-tickets are done and ready for acceptance.",
          }),
        ]
      : [],
  activePermission:
    isOpen &&
    st.plan !== "open" &&
    st.plan !== "done" &&
    st.activity === "none" &&
    ["none", "answer"].includes(st.notice) &&
    st.next === "none"
      ? {
          entryId: "req-1",
          source: "inbox",
          header: null,
          waitedLabel: "Waiting for reply · 4 min",
          question: 'Mark them as "unverified items" and advance to done?',
          command: null,
          diffPatch: null,
          options:
            st.requestMode === "terminal"
              ? []
              : st.requestMode === "question"
                ? [
                    {
                      label: "Mark as unverified, advance to done",
                      description:
                        "Android checks stay open as unverified items; the ticket moves to done now.",
                      keys: ["1"],
                    },
                    {
                      label: "Wait for Android testing",
                      description:
                        "Keep the ticket in review until observing, take control and input are tested on a device.",
                      keys: ["2"],
                    },
                  ]
                : [
                    { label: "1. Mark as unverified", description: null, keys: ["1"] },
                    { label: "2. Wait for Android", description: null, keys: ["2"] },
                    { label: "3. Other reply...", description: null, keys: ["3"] },
                  ],
          escapeKey: null,
          multiple: st.requestMode === "terminal",
          settled: false,
          settledLabel: null,
        }
      : null,
  activePlan:
    st.plan === "open" || st.plan === "folded"
      ? [
          { key: "1", text: "Merge SIGO-19 to SIGO-22", activeLabel: null, status: "completed" },
          {
            key: "2",
            text: "Run Standards and Spec reviews",
            activeLabel: "Running Standards and Spec reviews",
            status: "in_progress",
          },
          { key: "3", text: "Run pnpm check", activeLabel: null, status: "pending" },
          { key: "4", text: "Tick acceptance", activeLabel: null, status: "pending" },
        ]
      : [],
  changedFiles:
    st.plan === "done"
      ? [
          {
            name: "ChatPane.tsx",
            dir: "apps/desktop/src/chat",
            path: "apps/desktop/src/chat/ChatPane.tsx",
            added: 12,
            removed: 2,
          },
          {
            name: "ChatComposer.tsx",
            dir: "apps/desktop/src/chat",
            path: "apps/desktop/src/chat/ChatComposer.tsx",
            added: 6,
            removed: 2,
          },
        ]
      : [],
  backgroundItems:
    st.activity === "agents"
      ? [
          {
            id: "bg1",
            name: "Explore",
            desc: "Find every record kind Claude Code writes",
            meta: "2m 14s · 9 tools",
            latest: "Read contexts/conversations/src/claude-transcript.ts",
            status: "running",
          },
          {
            id: "bg2",
            name: "Command",
            desc: "Run the full check",
            meta: "Finished · 8m 12s",
            latest: "pnpm check",
            status: "done",
          },
        ]
      : st.activity === "collapsed"
        ? [
            {
              id: "bg1",
              name: "Explore",
              desc: "Audit schema",
              meta: "2m",
              latest: "Read",
              status: "running",
            },
            {
              id: "bg2",
              name: "Review",
              desc: "Standards",
              meta: "1m",
              latest: "oxlint",
              status: "running",
            },
            {
              id: "bg3",
              name: "Monitor",
              desc: "Gallery",
              meta: "40s",
              latest: "watch",
              status: "running",
            },
          ]
        : [],
  liveActivity: isSent
    ? { step: "Thinking", elapsedLabel: "0s", agentCount: 0, calls: [] }
    : isRunning
      ? {
          step: "Reading chat-thread.tsx",
          elapsedLabel: "1m 02s",
          agentCount: st.activity === "agents" ? 2 : st.activity === "collapsed" ? 4 : 0,
          calls: [
            { id: "c1", verb: "Read", what: "apps/desktop/src/chat/ChatPane.tsx" },
            { id: "c2", verb: "Started", what: "Explore · Audit transcripts", background: true },
          ],
        }
      : null,
  queuedMessages:
    st.plan === "open" ? [{ id: "q1", text: "Also add a CHANGELOG entry when you're done." }] : [],
  configOptions: [
    {
      id: "model",
      name: "Model",
      category: null,
      value: "opus",
      label: "Opus 5.5",
      note: null,
      more: null,
      choices: [{ value: "opus", name: "Opus 5.5", description: null, danger: false }],
    },
    {
      id: "effort",
      name: "Effort",
      category: null,
      value: "high",
      label: "High",
      note: null,
      more: null,
      choices: [{ value: "high", name: "High", description: null, danger: false }],
    },
  ],
  commands: [],
  context: {
    folderName: "sigo",
    folderPath: "~/Documents/GitHub/sigo",
    branch: "feat/sigo-13",
  },
  composerState: isOpen || normalizedStatus === "not_started" ? "ready" : "unavailable",
  draftConflict: null,
  unavailableReason: normalizedStatus === "unavailable" ? "unsupported_agent_version" : null,
  unavailableMessage:
    normalizedStatus === "unavailable"
      ? "Claude Code 2.3.0 is newer than this Sigo supports. The terminal still works."
      : null,
  needsTerminalReason: null,
  needsTerminalMessage: null,
  lastError:
    normalizedStatus === "error"
      ? "ENOENT: no such file or directory, open '~/.claude/projects/-Users-me-sigo/4f1c9e2a.jsonl'"
      : null,
  streaming: isSent || isRunning || st.next !== "none",
  hasOlder: st.loadingOlder,
  loadingOlder: st.loadingOlder,
  reopenCount: 0,
  stats: {
    totalEvents: 5,
    snapshotsPublished: 1,
    rowCount: 5,
    hasCodeBlock: false,
    hasDiff: false,
    hasPermission: true,
  },
};

const snapSignal = signal<ConversationSnapshotVm>(snapshot);

const waiting =
  st.next === "next"
    ? makeFixtureSidebarInbox({
        entries: [
          makeFixtureInboxEntry({
            terminalId: "t2",
            title: "Computer slowdown check",
            state: "Needs you",
            group: "Needs you",
          }),
        ],
      })
    : undefined;

/** Keeps what the pane sends, for the tests. */
const log = (line: string) => void Storage.setItem("chat_log", line);
registerComponentCommand("next-attention", () => {
  log("next");
  return true;
});

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} title="ChatThread" defaultSize={FIXTURE_SIZE}>
    <View class="flex-1 bg-surface-pane">
      <ChatPane
        paneId="thread-fixture"
        terminal={() => ({ environmentId: "local", coreId: "core", terminalId: "t1" })}
        active={() => true}
        theme={() => "dark"}
        fontSizePx={() => 15}
        onSwitchToTerminal={() => {}}
        fixtureSnapshot={snapSignal}
        fixtureInbox={() => waiting}
        fixtureSend={log}
        initialAnswered={st.next !== "none"}
        initialJumpToLatest={st.jumpToLatest}
        initialLiveExpanded={st.activity === "agents"}
        {...(noticeCopy !== undefined && {
          initialNotice: {
            ...noticeCopy,
            action: { label: "Open terminal", onPress: () => {} },
          },
        })}
      />
    </View>
  </Window>
));
