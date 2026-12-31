// Chat as the Host daemon sends it, for the Gallery and the Chat tests: the conversation of the IOSChat board and one
// status per state.
import type { ChatSnapshot, ChatState } from "@sigo/conversations/client";
import {
  ChatNoticeTone,
  ChatRequestSchema,
  ChatRowSchema,
  ChatStatusSchema,
  ChatStepKind,
  ChatUnavailableReason,
  ChatWorkState,
  createProto,
  type ChatQuestion,
  type ChatRequest,
  type ChatRow,
  type ChatStatus,
} from "@sigo/daemon-protocol";

import { FIXED_NOW } from "./fixtures.ts";

/** A message as plain values: what is left out is empty. */
type Init<T> = T extends readonly (infer Item)[]
  ? readonly Init<Item>[]
  : T extends { case: string; value: infer Value }
    ? { readonly case: T["case"]; readonly value: Init<Value> }
    : T extends object
      ? { readonly [Key in keyof T as Key extends `$${string}` ? never : Key]?: Init<T[Key]> }
      : T;

const minutesAgo = (minutes: number) => FIXED_NOW - minutes * 60_000;

export const chatRow = (row: Init<ChatRow>) => createProto<ChatRow>(ChatRowSchema, row as never);
export const chatStatus = (status: Init<ChatStatus>) =>
  createProto<ChatStatus>(ChatStatusSchema, status as never);

export function chatState(state: Partial<ChatState> = {}): ChatState {
  return {
    agent: "claude",
    agentName: "Claude Code",
    conversation: "c1",
    rows: CHAT_ROWS,
    older: false,
    status: IDLE,
    mayType: true,
    clock: 0,
    ...state,
  };
}

export function chatSnapshot(
  state: Partial<ChatState> = {},
  snapshot: Partial<ChatSnapshot> = {},
): ChatSnapshot {
  return {
    connection: "live",
    state: chatState(state),
    sent: [],
    answeredHere: undefined,
    ...snapshot,
  };
}

/** A request that asks one question. */
function chatRequest(
  id: string,
  question: Init<ChatQuestion>,
  request: Init<ChatRequest> = {},
): ChatRequest {
  const init: Init<ChatRequest> = { id, questions: [{ id: "q1", ...question }], ...request };
  return createProto<ChatRequest>(ChatRequestSchema, init as never);
}

export const asking = (request: ChatRequest, status: Init<ChatStatus> = {}): ChatStatus =>
  chatStatus({ ...status, phase: { case: "asking", value: { request } } });

export const IDLE = chatStatus({ phase: { case: "idle", value: {} } });

const option = (id: string, label: string, description = "") => ({ id, label, description });

export const QUESTIONS = {
  options: chatRequest(
    "r1",
    {
      text: "Mark the Android items as unverified and move on to done?",
      options: [option("1", "Mark as unverified"), option("2", "Wait for Android")],
      ownWords: true,
    },
    { about: "All four sub-tickets are merged and check passes." },
  ),
  longOptions: chatRequest("r2", {
    text: "Two shortcuts differ from the keymap. Which one is right?",
    options: [
      option("1", "Change the app to match the keymap, as the docs say"),
      option("2", "Change the keymap to match the app, because people already use it"),
    ],
    ownWords: true,
  }),
  several: chatRequest("r3", {
    text: "Which checks should run before the merge?",
    several: true,
    options: [
      option("1", "Types", "tsc and the Rust workspace"),
      option("2", "Lint"),
      option("3", "Mobile tests"),
    ],
    ownWords: true,
  }),
  many: chatRequest(
    "r4",
    {},
    {
      questions: [
        {
          id: "q1",
          text: "Where should it run?",
          options: [option("1", "Here"), option("2", "CI")],
        },
        { id: "q2", text: "How often?", options: [option("1", "Daily"), option("2", "Weekly")] },
      ],
    },
  ),
  permission: chatRequest(
    "r5",
    {
      text: "Run this command?",
      options: [
        option("1", "Yes"),
        option("2", "Yes, and don't ask again for pnpm"),
        option("3", "No, and tell Claude what to do differently"),
      ],
    },
    {
      command: "pnpm --filter @sigo/mobile test",
      files: [{ path: "src/keymap.ts", file: "/work/src/keymap.ts", added: 3, removed: 1 }],
    },
  ),
} as const;

export const CHAT_ROWS: readonly ChatRow[] = [
  chatRow({
    id: "you",
    at: minutesAgo(16),
    kind: {
      case: "you",
      value: { text: "Wrap up SIGO-13: merge what is left and run the check." },
    },
  }),
  chatRow({
    id: "steps",
    at: minutesAgo(14),
    opens: true,
    kind: { case: "steps", value: { line: "Read 2 files, ran 3 commands, edited 1 file" } },
  }),
  chatRow({
    id: "reply",
    at: minutesAgo(12),
    kind: {
      case: "reply",
      value: {
        text: "All four sub-tickets are merged and `pnpm check` passes. Android was only tested up to the pairing page.",
      },
    },
  }),
];

export const CHAT_STEP_ROWS: readonly ChatRow[] = [
  ...CHAT_ROWS.slice(0, 1),
  chatRow({
    id: "failed",
    at: minutesAgo(14),
    opens: true,
    kind: {
      case: "steps",
      value: {
        line: "Ran pnpm vitest run",
        problem: "1 failed",
        step: {
          id: "failed",
          kind: ChatStepKind.COMMAND,
          verb: "Ran",
          subject: "pnpm vitest run",
          problem: "1 test failed",
          state: ChatWorkState.FAILED,
          opens: true,
        },
      },
    },
  }),
  chatRow({
    id: "agent",
    at: minutesAgo(13),
    opens: true,
    kind: {
      case: "agent",
      value: {
        name: "Explore",
        task: "Find every record kind in transcripts",
        line: "Reading keymap.ts",
        state: ChatWorkState.RUNNING,
      },
    },
  }),
  chatRow({
    id: "notice",
    at: minutesAgo(12),
    kind: {
      case: "notice",
      value: { text: "The conversation was compacted", tone: ChatNoticeTone.DIVIDER },
    },
  }),
];

export const CHAT_BLOCK_ROWS: readonly ChatRow[] = [
  chatRow({
    id: "you",
    at: minutesAgo(16),
    kind: { case: "you", value: { text: "Show me the settled state of the card." } },
  }),
  chatRow({
    id: "blocks",
    at: minutesAgo(12),
    kind: {
      case: "reply",
      value: {
        text: [
          "### Settled state",
          "",
          "The card in `settled-card.tsx` keeps the question and says where it was answered:",
          "",
          "```tsx",
          'if (settled) return <Settled by="iPhone" at={answeredAt} />;',
          "return <Options options={options} />;",
          "```",
          "",
          "| State | Title | Body |",
          "| --- | --- | --- |",
          "| Waiting | The question | Options |",
          "| `settled` | Answered on iPhone | The choice |",
        ].join("\n"),
      },
    },
  }),
];

/** A finished turn that changed files. */
export const CHAT_RESULT_ROWS: readonly ChatRow[] = [
  ...CHAT_ROWS.slice(0, 2),
  chatRow({
    id: "result",
    at: minutesAgo(1),
    kind: { case: "reply", value: { text: "Two wrong shortcuts are fixed." } },
    end: {
      at: minutesAgo(1),
      durationMs: 250_000,
      files: [
        { path: "src/keymap.ts", file: "/work/src/keymap.ts", added: 30, removed: 10 },
        { path: "src/shortcuts.ts", file: "/work/src/shortcuts.ts", added: 8, removed: 2 },
      ],
    },
  }),
];

const screen = (...lines: readonly string[]) => ({
  lines: lines.map((text) => ({ spans: [{ text }] })),
  cursorLine: -1,
  cursorColumn: 0,
});

const PANEL = {
  id: "p1",
  title: "Claude Code shows this",
  screen: screen(
    " Select model",
    " Switch between Claude models. Applies to this session and future sessions.",
    "",
    " > 1. Default (recommended)  Opus 5.6",
    "   2. Sonnet                 Best for everyday tasks",
    "   3. Haiku                  Fastest for quick answers",
  ),
  keys: [
    { key: "enter", label: "Set as default" },
    { key: "s", label: "Use this session only" },
    { key: "esc", label: "Cancel" },
    { key: "up", label: "" },
    { key: "down", label: "" },
  ],
};

export const STATUSES = {
  working: chatStatus({
    phase: {
      case: "working",
      value: { since: minutesAgo(2), line: "Running pnpm check", agents: 0 },
    },
    tasks: {
      line: "2 of 4 done",
      now: "Running the full check",
      tasks: [
        { id: "t1", text: "Merge the sub-tickets", state: ChatWorkState.DONE },
        { id: "t2", text: "Update the boards", state: ChatWorkState.DONE },
        {
          id: "t3",
          text: "Run the full check",
          state: ChatWorkState.RUNNING,
          since: minutesAgo(1),
        },
        { id: "t4", text: "Verify on a device" },
      ],
    },
    background: {
      line: "1 agent in the background",
      items: [
        {
          id: "b1",
          text: "Find every record kind in transcripts",
          state: ChatWorkState.RUNNING,
          since: minutesAgo(2),
        },
      ],
    },
    queued: [{ id: "queued", text: "Then open a pull request." }],
  }),
  panel: chatStatus({ phase: { case: "panel", value: PANEL } }),
  password: chatStatus({
    phase: {
      case: "panel",
      value: {
        id: "p2",
        screen: screen("sudo powermetrics -n 1", "Password:"),
        keys: [{ key: "ctrl+c", label: "Cancel" }],
        secret: true,
      },
    },
  }),
  signIn: chatStatus({
    phase: {
      case: "panel",
      value: {
        id: "p3",
        screen: screen("Browser did not open? Use the url below to sign in"),
        keys: [{ key: "esc", label: "Cancel" }],
        link: "https://claude.ai/oauth",
      },
    },
  }),
  whole: chatStatus({
    phase: {
      case: "unavailable",
      value: {
        reason: ChatUnavailableReason.NOT_READABLE,
        text: "Sigo cannot read this version of Claude Code.",
        panel: { ...PANEL, title: "" },
      },
    },
  }),
  noAgent: chatStatus({
    phase: {
      case: "unavailable",
      value: {
        reason: ChatUnavailableReason.NO_AGENT,
        text: "No agent runs in this terminal.",
      },
    },
  }),
  notStarted: chatStatus({
    phase: { case: "notStarted", value: { example: 'Try "fix lint errors"' } },
  }),
  answered: chatStatus({
    phase: { case: "working", value: { since: minutesAgo(0), line: "Thinking" } },
    answered: {
      requestId: "r1",
      question: "Mark the Android items as unverified and move on to done?",
      answer: "Mark as unverified",
      device: "MacBook Pro",
      at: FIXED_NOW,
    },
  }),
  settings: chatStatus({
    phase: { case: "idle", value: {} },
    settings: [
      { id: "model", name: "Model", value: "Opus 5.6" },
      { id: "effort", name: "Effort", value: "High", waiting: "Medium" },
    ],
    limits: {
      line: "28%",
      usedPercent: 28,
      reportedAt: minutesAgo(2),
      groups: [
        {
          name: "",
          windows: [
            { name: "5 hours", usedPercent: 28, resetsAt: FIXED_NOW + 3 * 3_600_000 },
            { name: "This week", usedPercent: 61, resetsAt: FIXED_NOW + 3 * 86_400_000 },
          ],
        },
      ],
    },
  }),
} as const;
