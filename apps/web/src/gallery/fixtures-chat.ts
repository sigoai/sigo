import {
  ChatLineKind,
  ChatNoticeTone,
  ChatRequestKind,
  ChatStepKind,
  ChatWorkState,
} from "@sigo/daemon-protocol";

// oxlint-disable-next-line sigo/no-test-doubles -- The Gallery is a development page; production bundles leave it out.
import type { FakeChatScript, FakeDetail, FakeRow, FakeStatus } from "../ui/testing/fake-chat.ts";
import { GALLERY_NOW } from "./fixtures-shell.ts";

// What the computer sends for the states of the ChatThread, ChatComposer, RequestCard and ChatPanel boards.

const NOW = GALLERY_NOW.getTime();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const GALLERY_CHAT_STATUS: FakeStatus = {
  settings: [
    { id: "model", name: "Model", value: "Opus 5.6" },
    { id: "effort", name: "Effort", value: "High" },
    { id: "permissions", name: "Permissions", value: "Ask first", waiting: "Accept edits" },
  ],
  limits: {
    line: "28%",
    usedPercent: 28,
    reportedAt: NOW - 2 * MINUTE,
    groups: [
      {
        name: "",
        windows: [
          { name: "5 hours", usedPercent: 28, resetsAt: NOW + 2 * HOUR },
          { name: "This week", usedPercent: 12, resetsAt: NOW + 70 * HOUR },
        ],
      },
    ],
  },
};

const ROWS: readonly FakeRow[] = [
  {
    id: "compacted",
    at: NOW - 52 * MINUTE,
    opens: true,
    kind: {
      case: "notice",
      value: { text: "Context compacted", tone: ChatNoticeTone.DIVIDER },
    },
  },
  {
    id: "you-1",
    at: NOW - 50 * MINUTE,
    kind: {
      case: "you",
      value: { text: "Why do tool rows lose their status after I press Esc? Please fix it." },
    },
  },
  {
    id: "thought",
    at: NOW - 49 * MINUTE,
    kind: {
      case: "steps",
      value: {
        line: "Thought for 12s",
        step: {
          id: "thought-1",
          kind: ChatStepKind.THINKING,
          verb: "Thought for 12s",
          state: ChatWorkState.DONE,
          opens: true,
        },
      },
    },
  },
  {
    id: "reply-1",
    at: NOW - 49 * MINUTE,
    kind: {
      case: "reply",
      value: { text: "The reader drops results that arrive after an interrupt." },
    },
  },
  {
    id: "steps",
    at: NOW - 48 * MINUTE,
    opens: true,
    kind: {
      case: "steps",
      value: { line: "Read 2 files, edited 1 file, ran 1 command", problem: "1 failed" },
    },
  },
  {
    id: "agent",
    at: NOW - 47 * MINUTE,
    opens: true,
    kind: {
      case: "agent",
      value: {
        name: "Explore",
        task: "Find every place that reads a tool result",
        line: "6 tools · 1m 12s",
        state: ChatWorkState.DONE,
        tools: 6,
        durationMs: 72_000,
      },
    },
  },
  {
    id: "command",
    at: NOW - 47 * MINUTE,
    kind: { case: "you", value: { text: "/model", command: true } },
  },
  {
    id: "failed",
    at: NOW - 46 * MINUTE,
    kind: {
      case: "notice",
      value: { text: "API error: overloaded, tried again", tone: ChatNoticeTone.FAILED },
    },
  },
  {
    id: "reply-2",
    at: NOW - 46 * MINUTE,
    kind: {
      case: "reply",
      value: {
        text: [
          "Fixed. A turn that ends without a result now marks its tools `stopped`.",
          "- `is_error` results are failures\n- Everything else stays as it was",
          '```ts\nif (!result) return "stopped";\n```',
        ].join("\n\n"),
      },
    },
    end: {
      at: NOW - 46 * MINUTE,
      durationMs: 252_000,
      files: [
        { path: "src/chat-tools.ts", file: "/repo/src/chat-tools.ts", added: 14, removed: 3 },
        {
          path: "src/chat-tools.test.ts",
          file: "/repo/src/chat-tools.test.ts",
          added: 22,
          removed: 0,
        },
      ],
    },
  },
];

export const GALLERY_CHAT_DETAILS: Readonly<Record<string, FakeDetail>> = {
  steps: {
    steps: [
      {
        id: "s1",
        kind: ChatStepKind.FILE,
        verb: "Read",
        subject: "src/chat-tools.ts",
        note: "212 lines",
        state: ChatWorkState.DONE,
        opens: true,
      },
      {
        id: "s2",
        kind: ChatStepKind.EDIT,
        verb: "Edited",
        subject: "src/chat-tools.ts",
        added: 14,
        removed: 3,
        state: ChatWorkState.DONE,
        opens: true,
      },
      {
        id: "s3",
        kind: ChatStepKind.COMMAND,
        verb: "Ran",
        subject: "pnpm test",
        problem: "3 tests failed",
        state: ChatWorkState.FAILED,
        opens: true,
      },
    ],
  },
  s2: {
    lines: [
      { text: "function toolStatus(result?: ToolResult) {", number: 12, kind: ChatLineKind.PLAIN },
      { text: '  if (!result) return "done";', number: 13, kind: ChatLineKind.REMOVED },
      { text: '  if (!result) return "stopped";', number: 13, kind: ChatLineKind.ADDED },
    ],
    file: "/repo/src/chat-tools.ts",
    diff: true,
  },
};

const OPTIONS = [
  { id: "1", label: "Mark them as unverified", description: "The ticket moves to done now." },
  { id: "2", label: "Wait for Android", description: "The ticket stays in review until then." },
] as const;

const asking = (
  request: NonNullable<
    Extract<NonNullable<FakeStatus["phase"]>, { case: "asking" }>["value"]["request"]
  >,
): FakeStatus => ({
  ...GALLERY_CHAT_STATUS,
  phase: {
    case: "asking",
    value: { request: { kind: ChatRequestKind.QUESTION, since: NOW - 4 * MINUTE, ...request } },
  },
});

/** The conversation itself (ChatThread board). */
export const GALLERY_CHAT_THREADS = {
  result: {
    rows: ROWS,
    details: GALLERY_CHAT_DETAILS,
    status: { ...GALLERY_CHAT_STATUS, phase: { case: "idle", value: {} } },
  },
  working: {
    rows: ROWS.slice(0, 5),
    status: {
      ...GALLERY_CHAT_STATUS,
      phase: { case: "working", value: { since: NOW - 72_000, line: "Running pnpm check" } },
      queued: [{ id: "q1", text: "Then open a pull request" }],
      tasks: {
        line: "2 of 4 done",
        now: "Running the full check",
        tasks: [
          { id: "1", text: "Read the reader", state: ChatWorkState.DONE },
          { id: "2", text: "Fix the status", state: ChatWorkState.DONE },
          {
            id: "3",
            text: "Run the full check",
            state: ChatWorkState.RUNNING,
            since: NOW - 72_000,
          },
          { id: "4", text: "Write the change log" },
        ],
      },
      background: {
        line: "1 agent in the background",
        items: [
          {
            id: "b1",
            text: "Compare the boards with the code",
            state: ChatWorkState.RUNNING,
            since: NOW - 134_000,
          },
        ],
      },
    },
  },
  notStarted: {
    status: {
      ...GALLERY_CHAT_STATUS,
      phase: { case: "notStarted", value: { example: 'Try "fix lint errors"' } },
    },
  },
  unavailable: {
    mayType: false,
    status: {
      phase: {
        case: "unavailable",
        value: {
          text: "Sigo cannot read this conversation, so here is the terminal itself.",
          panel: { id: "screen", screen: { lines: [{ spans: [{ text: "$ claude --print" }] }] } },
        },
      },
    },
  },
} satisfies Record<string, FakeChatScript>;

/** The one card at the bottom (RequestCard and ChatPanel boards, ChatThread `password`). */
export const GALLERY_CHAT_CARDS = {
  question: {
    status: asking({
      id: "r1",
      about: "Android is checked up to the pairing page only.",
      questions: [
        { id: "q1", text: "How do we close this ticket?", options: OPTIONS, ownWords: true },
      ],
    }),
  },
  several: {
    status: asking({
      id: "r2",
      questions: [
        { id: "q1", text: "Which checks run now?", options: OPTIONS, several: true },
        { id: "q2", text: "Who reviews it?", options: OPTIONS },
      ],
    }),
  },
  permission: {
    status: asking({
      id: "r3",
      kind: ChatRequestKind.PERMISSION,
      command: "git push origin fix/tool-status",
      files: [
        {
          path: "src/chat-tools.ts",
          file: "/repo/src/chat-tools.ts",
          added: 1,
          removed: 1,
          lines: GALLERY_CHAT_DETAILS["s2"]?.lines,
        },
      ],
      questions: [
        {
          id: "q1",
          text: "Do you want to go on?",
          options: [
            { id: "1", label: "Yes" },
            { id: "2", label: "No" },
          ],
        },
      ],
    }),
  },
  panel: {
    status: {
      ...GALLERY_CHAT_STATUS,
      phase: {
        case: "panel",
        value: {
          id: "p1",
          screen: {
            lines: [
              { spans: [{ text: "Select a model", bold: true }] },
              { spans: [{ text: "> 1. Opus 5.6", color: 0x4a86d8 }] },
              { spans: [{ text: "  2. Sonnet 5.6", dim: true }] },
            ],
            cursorLine: -1,
          },
          keys: [
            { key: "enter", label: "Confirm" },
            { key: "esc", label: "Cancel" },
            { key: "up", label: "" },
            { key: "down", label: "" },
          ],
        },
      },
    },
  },
  password: {
    status: {
      ...GALLERY_CHAT_STATUS,
      phase: {
        case: "panel",
        value: {
          id: "p2",
          title: "The command asks for a password",
          text: "What you type goes to the terminal and is not kept.",
          secret: true,
          screen: { lines: [{ spans: [{ text: "[sudo] password:" }] }], cursorColumn: 17 },
          keys: [{ key: "esc", label: "Cancel" }],
        },
      },
    },
  },
} satisfies Record<string, FakeChatScript>;
