// What an agent asks and what its Bot answered (BotDecisionCard board, `kind` agent*).
import type {
  AgentRequestView,
  DelegatedAnswersView,
  DelegatedAnswerView,
} from "@sigo/bots/contract";

const OPEN = { state: "open", delivery: { state: "idle" } } as const;
const ASKED: AgentRequestView = {
  taskTitle: "Fix Safari pay click",
  waiting: "3m",
  about: "",
  command: "",
  files: [],
  ask: { kind: "terminal" },
  state: OPEN,
};
const option = (label: string) => ({ label, description: "" });

export const REQUESTS = {
  agentQuestion: {
    ...ASKED,
    ask: {
      kind: "questions",
      permission: false,
      questions: [
        {
          text: "Should the new test cover Chrome too?",
          several: false,
          options: [option("Only Safari"), option("Safari and Chrome")],
          ownWords: true,
        },
      ],
    },
  },
  agentSeveral: {
    ...ASKED,
    ask: {
      kind: "questions",
      permission: false,
      questions: [
        {
          text: "Which browser comes first?",
          several: false,
          options: [option("Only Safari"), option("Safari and Chrome")],
          ownWords: true,
        },
        {
          text: "Which checks should be done?",
          several: true,
          options: [option("Unit tests"), option("Browser tests"), option("Lint")],
          ownWords: false,
        },
      ],
    },
  },
  agentPermission: {
    ...ASKED,
    about: "Add the browser test runner",
    command: "pnpm add -D @playwright/test",
    ask: {
      kind: "questions",
      permission: true,
      questions: [
        {
          text: "Do you want to proceed?",
          several: false,
          options: [
            option("Yes"),
            option("Yes, and don\u2019t ask again for pnpm add"),
            option("No, and tell the agent what to do differently"),
          ],
          ownWords: true,
        },
      ],
    },
  },
  agentGuardrail: {
    ...ASKED,
    taskTitle: "Add an orders index",
    waiting: "9m",
    guardrail: "Production writes",
    command: 'psql "$PROD_DATABASE_URL" -f migrations/0312_orders_idx.sql',
    ask: { kind: "approval", question: "Do you want to proceed?" },
  },
  agentTerminal: ASKED,
} as const satisfies Record<string, AgentRequestView>;

export const LONG_COMMAND = [
  "psql \"$PROD_DATABASE_URL\" <<'SQL'",
  ...Array.from(
    { length: 60 },
    (_, shard) => `UPDATE orders SET region = 'eu-${shard + 1}' WHERE shard = ${shard + 1};`,
  ),
  "SQL",
].join("\n");

export const REQUEST_STATES = {
  notSent: {
    state: "open",
    delivery: { state: "not_sent", reason: "The Cloud computer did not reply." },
  },
  offline: { state: "offline", computer: { kind: "cloud" }, readAgo: "4 minutes" },
  stale: { state: "no_longer_needed" },
} as const satisfies Record<string, AgentRequestView["state"]>;

export const answered = (answer: string, elsewhere = false): AgentRequestView["state"] => ({
  state: "answered",
  answer,
  when: "2m",
  ...(elsewhere && { elsewhere }),
});

const ANSWER: DelegatedAnswerView = {
  requestId: "q3",
  asked: "pnpm add -D @playwright/test",
  answer: "Yes",
  reason: "The Task asks for a browser test, and this can be undone.",
  when: "2m",
  canCorrect: true,
  delivery: { state: "idle" },
};
const EARLIER: readonly DelegatedAnswerView[] = [
  {
    ...ANSWER,
    requestId: "q1",
    asked: "Which test folder?",
    answer: "apps/checkout/tests",
    reason: "The other checkout tests are there.",
    when: "9m",
  },
  {
    ...ANSWER,
    requestId: "q2",
    asked: "pnpm test pay-safari",
    reason: "It only runs the tests of this Task.",
    when: "6m",
  },
];
export const DELEGATED: DelegatedAnswersView = { answers: [...EARLIER, ANSWER] };
export const CORRECTED: DelegatedAnswersView = {
  answers: [
    ...EARLIER,
    {
      ...ANSWER,
      canCorrect: false,
      correction: { text: "Use the runner that is there.", waiting: true },
    },
  ],
};
