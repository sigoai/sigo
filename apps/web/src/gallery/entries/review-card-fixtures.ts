import type {
  ChecklistItemView,
  FailedQuestionView,
  FailureCauseView,
  LeftoverChangesView,
  ReviewDiffLine,
  ReviewDiffView,
  ReviewStateView,
  ResultPlace,
  ReviewView,
} from "@sigo/bots/contract";

// The sample data of the ReviewCard and BotDecisionCard boards.

const NOT_VERIFIED: ChecklistItemView = {
  id: "voiceover",
  text: "VoiceOver reads the button label and the price",
  verdict: "not_verified",
};
const NOT_MET: ChecklistItemView = {
  id: "german",
  text: "The label fits in German on a narrow phone",
  verdict: "not_met",
  basis: "pnpm test pay-label: 1 of 6 failed",
};
const GOOD: readonly ChecklistItemView[] = [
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

export const CHECKS: Record<
  "met" | "unverified" | "notMet" | "many" | "secondRound" | "none",
  readonly ChecklistItemView[]
> = {
  met: [
    {
      id: "voiceover",
      text: "VoiceOver reads the button label and the price",
      verdict: "met",
      basis: "pnpm test pay-label: 6 passed",
    },
    ...GOOD,
  ],
  unverified: [NOT_VERIFIED, ...GOOD],
  notMet: [NOT_MET, NOT_VERIFIED, ...GOOD],
  many: [
    NOT_MET,
    NOT_VERIFIED,
    {
      id: "popup",
      text: "The pay window opens when a pop-up blocker is on, also when the person has blocked pop-ups for this site only and opened it from a saved bookmark",
      verdict: "not_verified",
    },
    { id: "yen", text: "Yen amounts have no decimals", verdict: "not_verified" },
    ...Array.from({ length: 24 }, (_, index): ChecklistItemView => ({
      id: `met-${index}`,
      text: `Case ${index + 1} of the price list behaves as before`,
      verdict: "met",
      basis: "pnpm test pay-label: passed",
    })),
  ],
  secondRound: [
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
  ],
  none: [],
};

export const PICTURES: ReviewView["pictures"] = [
  { id: "safari", kind: "picture", label: "Safari" },
  { id: "chrome", kind: "picture", label: "Chrome" },
  { id: "recording", kind: "recording", label: "Recording, 0:42" },
];

export const IDLE: ReviewStateView = { state: "open", delivery: { state: "idle" } };
export const REVIEW_OFFLINE = {
  state: "offline",
  computer: { kind: "cloud" },
  readAgo: "4 minutes",
} satisfies ReviewStateView;
export const NO_REPLY = "The Cloud computer did not reply.";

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

export const REVIEW: ReviewView = {
  taskTitle: "Fix Safari pay click",
  revision: 1,
  waiting: "18m",
  agentSummary:
    "Safari held the click back. The button now reacts to the press itself, and to the keyboard.",
  checklist: CHECKS.unverified,
  changes: CHANGES,
  pictures: [],
  review: IDLE,
};

const added = (newLine: number, text: string): ReviewDiffLine => ({
  kind: "add",
  oldLine: null,
  newLine,
  text,
});
const same = (oldLine: number, newLine: number, text: string): ReviewDiffLine => ({
  kind: "context",
  oldLine,
  newLine,
  text,
});

export const DIFF: ReviewDiffView = {
  state: "ready",
  added: 142,
  removed: 38,
  fileCount: 6,
  files: [
    {
      path: "apps/checkout/src/pay-button.tsx",
      kind: "lines",
      added: 31,
      removed: 12,
      cutLines: 0,
      hunks: [
        {
          header: "@@ -1,3 +1,4 @@",
          oldStart: 1,
          oldLines: 3,
          newStart: 1,
          newLines: 4,
          lines: [
            same(1, 1, "export function PayButton({ total }) {"),
            {
              kind: "remove",
              oldLine: 2,
              newLine: null,
              text: "  return <button onClick={pay}>Pay</button>;",
            },
            added(2, "  const press = usePayClick(pay);"),
            added(3, "  return <button {...press}>Pay {total}</button>;"),
            same(3, 4, "}"),
          ],
        },
      ],
    },
    {
      path: "apps/checkout/src/use-pay-click.ts",
      fact: "New file",
      kind: "lines",
      added: 48,
      removed: 0,
      cutLines: 45,
      hunks: [
        {
          header: "@@ -0,0 +1,3 @@",
          oldStart: 0,
          oldLines: 0,
          newStart: 1,
          newLines: 3,
          lines: [
            added(1, "export function usePayClick(pay) {"),
            added(2, "  return { onPointerDown: pay, onKeyDown: onEnter(pay) };"),
            added(3, "}"),
          ],
        },
      ],
    },
    {
      path: "apps/checkout/tests/pay-safari.spec.ts",
      fact: "New file",
      kind: "lines",
      added: 57,
      removed: 0,
      cutLines: 55,
      hunks: [
        {
          header: "@@ -0,0 +1,2 @@",
          oldStart: 0,
          oldLines: 0,
          newStart: 1,
          newLines: 2,
          lines: [
            added(1, "test('opens within 300 ms', async ({ page }) => {"),
            added(2, "  await page.getByRole('button', { name: /Pay/ }).press('Enter');"),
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

export const LEFTOVER: LeftoverChangesView = {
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
};

export const CAUSES = {
  worktree: {
    kind: "worktree",
    taskTitle: "Fix Safari pay click",
    tries: 2,
    said: "fatal: could not create leading directories of 'worktrees/fix-safari-pay': No space left on device",
  },
  not_started: {
    kind: "not_started",
    taskTitle: "Fix Safari pay click",
    tries: 2,
    said: "Sigo starts only Claude Code and Codex.",
  },
  gaveUp: {
    kind: "gave_up",
    taskTitle: "Upgrade Vite to 7.2",
    tries: 2,
    said: "vite-plugin-pwa 0.19 does not work with Vite 7. I tried its beta and an override. Both end in the same error.",
  },
  lost: { kind: "lost", taskTitle: "Remove the old payment code", tries: 2 },
  model: {
    kind: "model",
    model: "DeepSeek",
    canRetry: true,
    said: "503 Service unavailable: the server is overloaded",
  },
  interrupted: {
    kind: "interrupted",
    computer: { kind: "cloud" },
    canRetry: true,
    message: "Checkout totals round wrong for JPY. Take a look.",
  },
} as const satisfies Record<string, FailureCauseView>;

const WAITING = {
  worktree: "1m",
  not_started: "1m",
  gaveUp: "6m",
  lost: "4m",
  model: "2m",
  interrupted: "2m",
} as const;

export const FAILURE_STATES = {
  open: { state: "open", delivery: { state: "idle" } },
  offline: { state: "offline", computer: { kind: "cloud" }, readAgo: "4 minutes" },
  notSent: { state: "open", delivery: { state: "not_sent", reason: NO_REPLY } },
  resolved: { state: "answered", answer: "restart", when: "2m" },
  resolvedElsewhere: { state: "answered", answer: "restart", when: "2m", elsewhere: true },
  stale: { state: "no_longer_needed" },
} as const satisfies Record<string, FailedQuestionView["state"]>;

export function failure(
  cause: keyof typeof CAUSES,
  state: keyof typeof FAILURE_STATES = "open",
): FailedQuestionView {
  const shown = FAILURE_STATES[state];
  return {
    cause: CAUSES[cause],
    waiting: WAITING[cause],
    // An agent that gave up is not started again without a word on what to try.
    state: shown.state === "answered" && cause === "gaveUp" ? { ...shown, answer: "tell" } : shown,
  };
}

export const LENT_CHANGES: ReviewView["changes"] = {
  ...CHANGES,
  note: "Counted from when you lent the terminal. Your own edits since then may be among them.",
};

export const RESULT_ON_BRANCH: ResultPlace = {
  text: "The result is on branch sigo/fix-safari-pay-click",
  copy: { what: "branch", value: "sigo/fix-safari-pay-click" },
};
export const RESULT_IN_FOLDER: ResultPlace = {
  text: "The result is in /Users/ada/.sigo-host/worktrees/shop-pay-click. Sigo could not put the result on a branch. Git took too long.",
  copy: { what: "path", value: "/Users/ada/.sigo-host/worktrees/shop-pay-click" },
};
