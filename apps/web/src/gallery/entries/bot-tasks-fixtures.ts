import {
  delegatedAnswerView,
  type BotAttachment,
  type BotConversationItem,
  type BotSummary,
  type LocalTask,
  type TaskAttempt,
} from "@sigo/bots/contract";
import type { LocalTaskCard } from "@sigo/bots/headless";

import { GALLERY_NOW } from "../fixtures.ts";

// The Tasks of DeskBotMaterials and BotBlocks (decision 0225).

const NOW = GALLERY_NOW.getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const IRIS: BotSummary = {
  id: "bot_iris",
  ownerConversationId: "bot_iris",
  ownerConversationScope: "main" as const,
  environmentId: "env_local",
  name: "Iris",
  preset: "issue-to-pr",
  avatar: { seed: 1, tone: 1 },
  responsibility: "Checkout engineer for zio-labs",
  runtime: "cloud",
  agentDriver: "claude-code",
  status: "active",
  createdAt: NOW - 30 * DAY,
  updatedAt: NOW - 5 * MIN,
  lastActivityAt: NOW - 5 * MIN,
  lastMessagePreview: "PR #10812 is ready",
  lastMessageSeq: 4,
  readSeq: 4,
  unread: false,
  needsYouCount: 0,
  inProgressCount: 1,
  pausedAt: null,
  soulUpdatedAt: NOW - 2 * HOUR,
  soulUpdatedBy: "user",
  memoryUpdatedAt: NOW - 5 * MIN,
  memoryUpdatedBy: "bot",
  memoryNoteCount: 14,
  autonomyLevel: "answer_for_me",
  guardrails: [],
};

function task(id: string, title: string, rest: Partial<LocalTask>): LocalTask {
  return {
    id,
    botId: IRIS.id,
    title,
    description: "",
    checklist: [],
    requirementsVersion: 1,
    state: "nobody_working",
    attempts: [],
    revisions: [],
    openDecisions: [],
    keptWorktrees: [],
    agentRequests: [],
    ...rest,
  };
}

function attempt(id: string, createdAt: number, rest: Partial<TaskAttempt> = {}): TaskAttempt {
  return {
    id,
    state: "running",
    origin: "dispatched",
    requirementsVersion: 1,
    createdAt,
    startedAt: createdAt,
    ...rest,
  };
}

const EVIDENCE: NonNullable<TaskAttempt["evidence"]> = {
  checks: [
    {
      item: "Coupons add up in the total",
      finding: "met",
      basis: { kind: "command", command: "pnpm test coupons", ending: "exit 0", output: "" },
    },
    {
      item: "The receipt names each coupon",
      finding: "met",
      basis: { kind: "file", path: "apps/checkout/receipt.tsx" },
    },
    { item: "An expired coupon says why", finding: "not_verified" },
  ],
  changes: {
    kind: "captured",
    files: [],
    totalFiles: 4,
    addedLines: 42,
    removedLines: 8,
    leftOut: [],
  },
  preview: { title: "Checkout", asleep: false },
};

export const COUPONS = task("t11", "Let two coupons work together", {
  description:
    "Shoppers can use one coupon today. Let them use two, and show both on the receipt.\n\n- [ ] Coupons add up in the total\n- [ ] The receipt names each coupon\n- [ ] An expired coupon says why",
  checklist: [
    "Coupons add up in the total",
    "The receipt names each coupon",
    "An expired coupon says why",
  ],
  state: "needs_you",
  attempts: [
    attempt("a11", NOW - 50 * MIN, {
      state: "delivered",
      endedAt: NOW - 6 * MIN,
      evidence: EVIDENCE,
      botTerminal: { coreId: "core", terminalId: "term_11", inUse: true },
    }),
  ],
  revisions: [
    {
      number: 1,
      attemptId: "a11",
      review: "open",
      summary: "Two coupons add up now, and the receipt lists both.",
      presentedAt: NOW - 6 * MIN,
    },
  ],
  openDecisions: [{ kind: "review", revision: 1 }],
});

const answered = (
  id: string,
  command: string,
  reason: string,
  at: number,
): LocalTask["agentRequests"][number] => ({
  id,
  attemptId: "a13",
  kind: "permission",
  state: "answered",
  about: "",
  command,
  files: [],
  questions: [],
  canApprove: false,
  answeredByBot: true,
  answer: "Yes",
  reason,
  correction: "",
  correctionWaiting: false,
  askedAt: at,
  answeredAt: at,
  cut: false,
});

export const FASTER = task("t13", "Make the checkout page open faster", {
  description: "It takes four seconds on a phone. Two would be good.",
  checklist: [],
  state: "working",
  attempts: [
    attempt("a13", NOW - 9 * MIN, {
      botTerminal: { coreId: "core", terminalId: "term_13", inUse: true },
    }),
  ],
  conversationId: "said",
  agentRequests: [
    answered("q1", "pnpm test checkout", "It only runs the tests of this Task.", NOW - 7 * MIN),
    answered("q2", "pnpm add -D web-vitals", "The Task asks for a measured time.", NOW - 5 * MIN),
  ],
});

const file = (id: string, name: string, more: Partial<BotAttachment> = {}) => ({
  conversationId: "group",
  attachment: {
    id,
    name,
    mediaType: "text/csv",
    size: 1_258_291,
    kind: { type: "file" },
    bytes: { state: "kept" },
    quoted: false,
    ...more,
  } satisfies BotAttachment,
});
const SHOT = file("shot", "safari-pay.png", {
  mediaType: "image/png",
  size: 421_888,
  kind: { type: "image", width: 1440, height: 900 },
});

export const WITH_FILES: LocalTask = {
  ...FASTER,
  id: "t16",
  attachments: [SHOT, file("csv", "receipts-december.csv")],
};

/** One is still on the computer that the Bot came from, and the owner removed another. */
export const WAITS_FOR_FILE: LocalTask = {
  ...WITH_FILES,
  id: "t17",
  attempts: [attempt("a17", NOW - MIN, { state: "queued" })],
  attachments: [
    file("csv", "receipts-december.csv", {
      bytes: { state: "awaited", environmentId: "env_old", computerName: "MacBook Pro" },
    }),
    file("shot", "safari-pay.png", { bytes: { state: "removed", reason: "by_owner" } }),
  ],
};

export const NOT_STARTED = task("t14", "Remove the old payment code", {
  description: "Nothing uses it since March.",
});

const done = (id: string, title: string, at: number) =>
  task(id, title, {
    state: "done",
    acceptedRevision: 1,
    revisions: [
      {
        number: 1,
        attemptId: `a_${id}`,
        review: "accepted",
        summary: "",
        presentedAt: at - HOUR,
        answeredAt: at,
      },
    ],
  });

export const TASKS: readonly LocalTask[] = [
  FASTER,
  COUPONS,
  task("t15", "Check the tax of Swiss orders", {
    state: "working",
    attempts: [attempt("a15", NOW - 2 * MIN, { state: "queued" })],
  }),
  NOT_STARTED,
  done("t41", "Fix Safari pay click", NOW - 20 * MIN),
  done("t9", "Coupons show their end date", NOW - DAY),
  done("t8", "Upgrade the test runner", NOW - 3 * DAY),
  done("t7", "Shorten the names of the shipping options", NOW - 5 * DAY),
];

/** What the owner and Iris say about `FASTER`. */
export const SAID: readonly BotConversationItem[] = [
  {
    kind: "user_message",
    id: "said_1",
    botId: "bot_iris",
    conversationId: "said",
    seq: 1,
    turnId: "turn_1",
    text: "Does it get faster on old phones too?",
    source: { kind: "trusted_device" },
    createdAt: NOW - 3 * MIN,
  },
  {
    kind: "assistant_message",
    id: "said_2",
    botId: "bot_iris",
    conversationId: "said",
    seq: 2,
    turnId: "turn_1",
    parts: [
      {
        id: "reply",
        kind: "text",
        text: "Yes. The agent measured **1.8 s** on a phone from 2019, and `checkout.css` is still to do.",
      },
    ],
    createdAt: NOW - 2 * MIN,
  },
];

/** What Iris answered the agents of `task`. */
export function answersOf(task: LocalTask): readonly LocalTaskCard[] {
  const answers = task.agentRequests.map((request) =>
    delegatedAnswerView(task, request, NOW, { state: "idle" }),
  );
  return task.attempts.map(({ id }) => ({
    kind: "answers",
    key: `${task.id}:answers:${id}`,
    task,
    open: false,
    answeredHere: false,
    view: { answers },
  }));
}
