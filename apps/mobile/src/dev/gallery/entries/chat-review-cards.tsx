// The cards of decision 0208: a Review, its diff, the changes left after Accept, and a failed Question (boards
// ReviewCard and BotDecisionCard `cause`).
import type {
  FailedQuestionView,
  FailureCauseView,
  LocalTaskRow,
  ResultPlace,
  ReviewDiffView,
  ReviewStateView,
  ReviewView,
} from "@sigo/bots/contract";
import { View } from "react-native";

import {
  FailedQuestionCard,
  LeftoverChangesCard,
  LocalTaskRows,
  ReviewCard,
  ReviewCardLoading,
  ReviewChanges,
  type DecisionCardPlace,
} from "../../../ui/index.ts";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

const CHAT: DecisionCardPlace = { kind: "chat" };
const HOME: DecisionCardPlace = {
  kind: "home",
  bot: { name: "Iris", avatar: { seed: 1, tone: 1 } },
  computer: { kind: "cloud" },
  onOpenChat: noop,
  onLater: noop,
};
const NO_REPLY = "The Cloud computer did not reply.";
const TASK_ROWS: readonly LocalTaskRow[] = [
  {
    id: "pay",
    title: "Fix Safari pay click",
    line: "Needs your answer",
    sign: "needs",
    agent: "claude-code",
  },
  {
    id: "notes",
    title: "Release notes for 0.2.0",
    line: "Claude Code is working on it",
    sign: "working",
    agent: "claude-code",
  },
  { id: "coupons", title: "Let two coupons work together", line: "Starts next" },
];
const OFFLINE = {
  state: "offline",
  computer: { kind: "cloud" },
  readAgo: "4 minutes",
} as const;

const RESULT_ON_BRANCH: ResultPlace = {
  text: "The result is on branch sigo/fix-safari-pay-click",
  copy: { what: "branch", value: "sigo/fix-safari-pay-click" },
};
const RESULT_IN_FOLDER: ResultPlace = {
  text: "The result is in /Users/ada/.sigo-host/worktrees/shop-pay-click. Sigo could not put the result on a branch. Git took too long.",
  copy: { what: "path", value: "/Users/ada/.sigo-host/worktrees/shop-pay-click" },
};

const MET: ReviewView["checklist"] = [
  {
    id: "safari",
    text: "The pay window opens within 300 ms in Safari 17",
    verdict: "met",
    basis: "pnpm test pay-safari: 14 passed",
  },
  {
    id: "others",
    text: "Chrome and Firefox behave as before",
    verdict: "met",
    basis: "pnpm test:e2e checkout: 38 passed",
  },
];
const UNVERIFIED: ReviewView["checklist"] = [
  { id: "voice", text: "VoiceOver reads the button label and the price", verdict: "not_verified" },
  ...MET,
];
const NOT_MET: ReviewView["checklist"] = [
  {
    id: "german",
    text: "The label fits in German on a narrow phone",
    verdict: "not_met",
    basis: "pnpm test pay-label: 1 of 6 failed",
  },
  ...UNVERIFIED,
];

const SECOND_ROUND: ReviewView["checklist"] = [
  {
    id: "voiceover",
    text: "VoiceOver reads the button label and the price",
    verdict: "not_verified",
    reason: "Verified in r1, not repeated",
  },
  {
    id: "safari",
    text: "The pay window opens within 300 ms in Safari 17",
    verdict: "met",
    basis: "cat > pay-safari.spec.ts <<'E'\u2026: 14 passed",
    wholeCommand:
      "cat > pay-safari.spec.ts <<'E'\ntest('opens within 300 ms', payWindowOpens);\nE\npnpm test pay-safari",
  },
  {
    id: "others",
    text: "Chrome and Firefox behave as before",
    verdict: "met",
    basis:
      "The same command as for \u201cThe pay window opens within 300 ms in Safari 17\u201d: 14 passed",
  },
];

const CHANGES = {
  kind: "files",
  fileCount: 6,
  added: 142,
  removed: 38,
  paths: [
    "apps/checkout/src/pay-button.tsx",
    "apps/checkout/src/use-pay-click.ts",
    "apps/checkout/tests/pay-safari.spec.ts",
  ],
} as const;

const REVIEW: ReviewView = {
  taskTitle: "Fix Safari pay click",
  revision: 1,
  waiting: "18m",
  agentSummary:
    "Safari held the click back. The button now reacts to the press itself, and to the keyboard.",
  checklist: UNVERIFIED,
  changes: CHANGES,
  pictures: [],
  review: { state: "open", delivery: { state: "idle" } },
};

function review(label: string, part: Partial<ReviewView> = {}, place = CHAT) {
  return {
    label,
    render: () => (
      <ReviewCard
        origin={
          label.includes("asked=true")
            ? {
                conversationId: "group",
                title: "Payout export",
                speaker: "Mei",
                sourceLabel: "#eng (Telegram)",
              }
            : undefined
        }
        onOpenOutside={noop}
        review={{ ...REVIEW, ...part }}
        botName="Iris"
        place={place}
        onAnswer={noop}
        onOpenChanges={noop}
        onOpenPicture={noop}
        onOpenPreview={noop}
        onShowNewer={noop}
      />
    ),
  };
}

const ANSWERS: readonly (readonly [string, ReviewStateView])[] = [
  ["sending", { state: "open", delivery: { state: "sending", answer: "accept" } }],
  ["notSent", { state: "open", delivery: { state: "not_sent", reason: NO_REPLY } }],
  ["offline", OFFLINE],
  ["offlineNotSent", { ...OFFLINE, notSent: true }],
  ["superseded", { state: "superseded", by: 2, onScreen: true, when: "now" }],
  ["resolved", { state: "accepted", when: "2m" }],
  ["changesRequested", { state: "changes_requested", when: "2m" }],
  ["resolvedElsewhere", { state: "accepted", when: "2m", elsewhere: true }],
  ["supersededLine", { state: "superseded", by: 2, onScreen: false, when: "2m" }],
];

const DIFF: ReviewDiffView = {
  state: "ready",
  added: 142,
  removed: 38,
  fileCount: 3,
  files: [
    {
      path: "apps/checkout/src/pay-button.tsx",
      kind: "lines",
      added: 31,
      removed: 12,
      cutLines: 40,
      hunks: [
        {
          header: "@@ -1,2 +1,3 @@",
          oldStart: 1,
          oldLines: 2,
          newStart: 1,
          newLines: 3,
          lines: [
            {
              kind: "context",
              oldLine: 1,
              newLine: 1,
              text: "export function PayButton({ total }) {",
            },
            {
              kind: "remove",
              oldLine: 2,
              newLine: null,
              text: "  return <button onClick={pay}>Pay</button>;",
            },
            { kind: "add", oldLine: null, newLine: 2, text: "  const press = usePayClick(pay);" },
            {
              kind: "add",
              oldLine: null,
              newLine: 3,
              text: "  return <button {...press}>Pay {total}</button>;",
            },
          ],
        },
      ],
    },
    { path: "pnpm-lock.yaml", kind: "long", added: 6, removed: 26, reading: false },
    {
      path: "apps/checkout/tests/run-safari.sh",
      fact: "Can be run as a program now",
      kind: "unread",
      reason: "No lines were changed.",
    },
    {
      path: "apps/checkout/src/pay-icon.png",
      fact: "Renamed from apps/checkout/src/icon.png",
      kind: "picture",
    },
  ],
};

const CAUSES = {
  worktree: {
    kind: "worktree",
    taskTitle: "Fix Safari pay click",
    tries: 2,
    said: "fatal: could not create leading directories of 'worktrees/fix-safari-pay': No space left on device",
  },
  gaveUp: {
    kind: "gave_up",
    taskTitle: "Upgrade Vite to 7.2",
    tries: 2,
    said: "vite-plugin-pwa 0.19 does not work with Vite 7. I tried its beta and an override.",
  },
  lost: { kind: "lost", taskTitle: "Remove the old payment code", tries: 2 },
} as const satisfies Record<string, FailureCauseView>;

function failed(
  cause: keyof typeof CAUSES,
  state: string,
  view: FailedQuestionView["state"] = { state: "open", delivery: { state: "idle" } },
  place = CHAT,
) {
  return {
    label: `platform=ios, kind=question, cause=${cause}, state=${state}`,
    render: () => (
      <FailedQuestionCard
        question={{ cause: CAUSES[cause], waiting: "4m", state: view }}
        botName="Iris"
        place={place}
        onAnswer={noop}
      />
    ),
  };
}

export const reviewCardGalleryEntries: readonly GalleryEntry[] = [
  {
    component: "ReviewCard",
    states: [
      review("platform=ios, place=chat, state=open, asked=true"),
      review("platform=ios, place=chat, state=open, checks=unverified"),
      review("platform=ios, place=home, state=open", {}, HOME),
      review("platform=ios, place=chat, state=open, checks=met", { checklist: MET }),
      review("platform=ios, place=chat, state=open, checks=notMet", { checklist: NOT_MET }),
      review("platform=ios, place=chat, state=open, checks=secondRound", {
        checklist: SECOND_ROUND,
      }),
      review("platform=ios, place=chat, state=open, checks=many", {
        checklist: [
          ...NOT_MET,
          ...Array.from({ length: 24 }, (_, index) => ({
            id: `met-${index}`,
            text: `Case ${index + 1} of the price list behaves as before`,
            verdict: "met" as const,
            basis: "pnpm test pay-label: passed",
          })),
        ],
      }),
      review("platform=ios, place=chat, state=open, checks=none", { checklist: [] }),
      review("platform=ios, place=chat, state=open, repository=false", {
        changes: { kind: "no_repository" },
      }),
      review("platform=ios, place=chat, state=open, lent=true", {
        changes: {
          ...CHANGES,
          note: "Counted from when you lent the terminal. Your own edits since then may be among them.",
        },
      }),
      review("platform=ios, place=chat, state=open, pictures=true", {
        pictures: [
          { id: "safari", kind: "picture", label: "Safari" },
          { id: "chrome", kind: "picture", label: "Chrome" },
          { id: "recording", kind: "recording", label: "0:42" },
        ],
      }),
      ...ANSWERS.map(([state, view]) =>
        review(`platform=ios, place=chat, state=${state}`, { review: view }),
      ),
      review("platform=ios, place=chat, state=resolvedOnBranch", {
        review: { state: "accepted", when: "2m" },
        resultPlace: RESULT_ON_BRANCH,
      }),
      review("platform=ios, place=chat, state=resolvedInFolder", {
        review: { state: "accepted", when: "2m" },
        resultPlace: RESULT_IN_FOLDER,
      }),
      review("platform=ios, place=home, state=offline", { review: OFFLINE }, HOME),
    ],
  },
  {
    component: "LocalTaskRows",
    states: [
      { label: "block=tasks", render: () => <LocalTaskRows tasks={TASK_ROWS} onOpen={noop} /> },
      {
        label: "block=taskWaits",
        render: () => <LocalTaskRows tasks={TASK_ROWS.slice(0, 1)} onOpen={noop} />,
      },
    ],
  },
  {
    component: "ReviewCardLoading",
    states: [{ label: "platform=ios, state=loading", render: () => <ReviewCardLoading /> }],
  },
  {
    component: "ReviewChanges",
    states: (
      [
        ["changes", DIFF],
        ["changesLoading", { state: "loading" }],
        ["changesFailed", { state: "failed", reason: NO_REPLY }],
      ] as const
    ).map(([state, diff]) => ({
      label: `platform=ios, state=${state}`,
      render: () => (
        // The list needs a height of its own in the scrolling Gallery.
        <View className={state === "changes" ? "h-[560px]" : ""}>
          <ReviewChanges diff={diff} onClose={noop} onShowFile={noop} />
        </View>
      ),
    })),
  },
  {
    component: "LeftoverChangesCard",
    states: [
      {
        label: "platform=ios, state=leftover",
        render: () => (
          <LeftoverChangesCard
            place={{ kind: "chat" }}
            leftover={{
              revision: 1,
              directory: "/Users/you/.sigo/worktrees/checkout/fix-safari-pay",
              fileCount: 2,
              missing: [],
              canDiscard: true,
              files: [
                { path: "apps/checkout/src/pay-button.tsx", lines: { added: 11, removed: 3 } },
                { path: "apps/checkout/src/pay-copy.ts", lines: { added: 7, removed: 0 } },
              ],
              state: { state: "open", delivery: { state: "idle" } },
            }}
            onAnswer={noop}
          />
        ),
      },
    ],
  },
  {
    component: "FailedQuestionCard",
    states: [
      failed("worktree", "open"),
      failed("gaveUp", "open"),
      failed("lost", "open"),
      failed("gaveUp", "offline", OFFLINE),
      failed("gaveUp", "notSent", {
        state: "open",
        delivery: { state: "not_sent", reason: NO_REPLY },
      }),
      failed("gaveUp", "resolved", { state: "answered", answer: "tell", when: "2m" }),
      failed("lost", "home", { state: "open", delivery: { state: "idle" } }, HOME),
    ],
  },
];
