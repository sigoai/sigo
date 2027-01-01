import type { TaskPriority } from "../../../contexts/tasks/src/contract.ts";
import type { ProjectStatus } from "../../../contexts/workspaces/src/contract.ts";

// Demo content of a Workspace environment: a payments team in the middle of a checkout relaunch. The set is chosen so
// that every Project status, Task status, priority, due-date state, and document block type has something to show.
// `{{kind:key}}` in Markdown becomes a mention of that person, Task, Project, or document.

export type Person = "ada" | "mei" | "sam" | "jordan";

export interface DemoProject {
  readonly key: string;
  readonly name: string;
  readonly summary: string;
  readonly status: ProjectStatus;
  readonly icon: string;
  readonly color: "tile-1" | "tile-2" | "tile-3" | "tile-4";
  readonly lead: Person | null;
  /** Days from today. */
  readonly target?: number;
  readonly repositories?: readonly string[];
  readonly brief?: string;
  readonly deleted?: true;
}

export const DEMO_PROJECTS: readonly DemoProject[] = [
  {
    key: "checkout",
    name: "Checkout relaunch",
    summary: "One-page checkout with 3DS2 and saved cards, live for every merchant.",
    status: "in_progress",
    icon: "card",
    color: "tile-1",
    lead: "ada",
    target: 21,
    repositories: ["github.com/acme-pay/checkout-web", "github.com/acme-pay/payments-api"],
    brief: `## Goal

Raise checkout completion from **71%** to **80%** without raising the fraud rate.

## Scope

- One page instead of four steps
- 3DS2 challenge inside the page, no redirect
- Saved cards for returning buyers

## Out of scope

Crypto payouts and gift cards. {{person:mei}} owns the risk rules in {{project:fraud}}.

## Done when

1. All merchants are on the new page
2. The old flow is deleted
3. Support has used {{doc:runbook}} in one drill
`,
  },
  {
    key: "fraud",
    name: "Fraud signals v2",
    summary: "Score every payment with device and velocity signals before authorization.",
    status: "in_progress",
    icon: "shield",
    color: "tile-2",
    lead: "mei",
    target: -3,
    repositories: ["github.com/acme-pay/risk-engine"],
    brief:
      "Replace the nightly rules job with a score at authorization time, within **50 ms** at p99.",
  },
  {
    key: "ledger",
    name: "Ledger migration",
    summary: "Move balances to the double-entry ledger and retire the old tables.",
    status: "planned",
    icon: "box",
    color: "tile-3",
    lead: "sam",
    target: 60,
    repositories: ["github.com/acme-pay/ledger"],
  },
  {
    key: "partner-api",
    name: "Partner API",
    summary: "Let platforms create merchants and read payouts.",
    status: "backlog",
    icon: "globe",
    color: "tile-4",
    lead: null,
  },
  {
    key: "refunds",
    name: "Self-service refunds",
    summary: "Merchants refund from the dashboard. Waiting for the ledger.",
    status: "paused",
    icon: "bolt",
    color: "tile-2",
    lead: "sam",
    target: 90,
  },
  {
    key: "apple-pay",
    name: "Apple Pay",
    summary: "Apple Pay on web and in the iOS SDK.",
    status: "completed",
    icon: "flag",
    color: "tile-1",
    lead: "ada",
    target: -14,
  },
  {
    key: "crypto",
    name: "Crypto payouts",
    summary: "Stopped: too few merchants asked for it.",
    status: "canceled",
    icon: "bolt",
    color: "tile-4",
    lead: "mei",
  },
  {
    key: "gift-cards",
    name: "Gift cards",
    summary: "Deleted by the seed so that restore can be tried.",
    status: "backlog",
    icon: "card",
    color: "tile-3",
    lead: "ada",
    deleted: true,
  },
];

export const DEMO_LABELS = [
  { key: "bug", group: "type", name: "Bug", color: "label-red" },
  { key: "feature", group: "type", name: "Feature", color: "label-violet" },
  { key: "improvement", group: "type", name: "Improvement", color: "label-blue" },
  { key: "web", group: "area", name: "Web", color: "label-teal" },
  { key: "api", group: "area", name: "API", color: "label-green" },
  { key: "ios", group: "area", name: "iOS", color: "label-gray" },
  { key: "customer", group: null, name: "Customer request", color: "label-orange" },
  { key: "security", group: null, name: "Security", color: "label-yellow" },
  { key: "legacy", group: null, name: "Old checkout", color: "label-gray", archived: true },
] as const;
export type LabelKey = (typeof DEMO_LABELS)[number]["key"];

export type DemoStatus =
  | "backlog"
  | "planned"
  | "in_progress"
  | "blocked"
  | "in_review"
  | "changes_requested"
  | "accepted"
  | "canceled"
  | "duplicate";

export interface DemoTask {
  readonly key: string;
  readonly title: string;
  readonly status: DemoStatus;
  readonly priority?: TaskPriority;
  readonly owner?: Person;
  /** Days from today. */
  readonly due?: number;
  readonly project?: string;
  readonly parent?: string;
  readonly labels?: readonly LabelKey[];
  readonly description?: string;
  readonly comments?: readonly (readonly [Person, string])[];
  /** The agent that made the last status change, shown in Activity. */
  readonly via?: { readonly agent: string; readonly reason: string };
  readonly deleted?: true;
  readonly blockedBy?: readonly string[];
  readonly relatedTo?: readonly string[];
  readonly duplicateOf?: string;
}

export const DEMO_TASKS: readonly DemoTask[] = [
  {
    key: "safari",
    title: "Pay button does nothing in Safari 17 after a declined card",
    status: "in_progress",
    priority: "urgent",
    owner: "ada",
    due: 0,
    project: "checkout",
    labels: ["bug", "web", "customer"],
    description: `Reported by two merchants. The first card is declined, the buyer enters another one, and **Pay** no longer reacts.

## Steps

1. Open checkout in Safari 17.4
2. Pay with \`4000 0000 0000 0002\`
3. Enter a valid card and press **Pay**

## Expected

The second attempt is sent.

- [x] Reproduce on a real device
- [x] Find the listener that is lost
- [ ] Add a regression test

\`\`\`ts
form.addEventListener("submit", onSubmit, { once: true }); // never attached again
\`\`\`

See {{doc:runbook}} for the rollback.`,
    comments: [
      ["mei", "Same symptom in the iOS in-app browser. I can send a recording."],
      ["ada", "Found it: the submit listener uses `once: true`. A fix is in review today."],
      ["sam", "Support has 6 open tickets about this. Please tell me when it is out."],
    ],
    via: { agent: "Claude Code", reason: "Reproduced the bug and started on the fix" },
  },
  {
    key: "one-page",
    title: "Build the one-page checkout",
    status: "in_progress",
    priority: "high",
    owner: "ada",
    due: 9,
    project: "checkout",
    labels: ["feature", "web"],
    description:
      "Replaces the four-step flow. The layout is agreed in {{doc:design}}; the sub-tasks can ship one by one.",
    comments: [["sam", "Will the page support right-to-left languages at launch?"]],
  },
  {
    key: "address",
    title: "Address form with autocomplete",
    status: "accepted",
    priority: "medium",
    owner: "sam",
    parent: "one-page",
    labels: ["web"],
  },
  {
    key: "card-fields",
    title: "Card fields in an isolated frame",
    status: "in_review",
    priority: "high",
    owner: "ada",
    due: 2,
    parent: "one-page",
    labels: ["web", "security"],
    via: { agent: "Codex", reason: "All tests pass; ready for review" },
  },
  {
    key: "summary",
    title: "Order summary that updates with shipping",
    status: "planned",
    blockedBy: ["card-fields"],
    priority: "medium",
    owner: "mei",
    due: 6,
    parent: "one-page",
  },
  {
    key: "summary-tax",
    title: "Show tax per region",
    status: "backlog",
    priority: "low",
    parent: "summary",
  },
  {
    key: "threeds",
    title: "Run the 3DS2 challenge without leaving the page",
    status: "changes_requested",
    priority: "high",
    owner: "mei",
    due: 4,
    project: "checkout",
    labels: ["feature", "api"],
    description:
      "The bank page opens in a dialog. If the dialog is closed, the payment stays open for 10 minutes.",
    comments: [
      ["ada", "The timeout message blames the buyer. Can it say what to do next?"],
      ["mei", "Agreed. I will write: Your bank did not answer. Try again or use another card."],
    ],
  },
  {
    key: "saved-cards",
    title: "Let returning buyers pay with a saved card",
    status: "blocked",
    priority: "medium",
    owner: "sam",
    due: 12,
    project: "checkout",
    labels: ["feature", "customer"],
    comments: [["sam", "Blocked until legal confirms the consent text."]],
  },
  {
    key: "copy",
    title: "Rewrite the decline messages",
    status: "in_review",
    priority: "low",
    owner: "mei",
    due: 1,
    project: "checkout",
    labels: ["improvement"],
  },
  {
    key: "load-test",
    title: "Load test checkout at 3x the Black Friday peak",
    status: "planned",
    blockedBy: ["threeds", "copy"],
    relatedTo: ["velocity"],
    priority: "high",
    owner: "sam",
    due: 14,
    project: "checkout",
    labels: ["api"],
  },
  {
    key: "remove-old",
    title: "Delete the four-step flow",
    status: "backlog",
    blockedBy: ["load-test", "analytics"],
    priority: "none",
    project: "checkout",
  },
  {
    key: "analytics",
    title: "Track where buyers leave checkout",
    status: "accepted",
    priority: "medium",
    owner: "mei",
    project: "checkout",
    labels: ["web"],
  },
  {
    key: "feature-flag",
    title: "Put the new checkout behind a flag per merchant",
    status: "accepted",
    priority: "high",
    owner: "ada",
    project: "checkout",
    labels: ["api"],
    via: { agent: "Claude Code", reason: "Flag is live for the three pilot merchants" },
  },
  {
    key: "velocity",
    title: "Count failed cards per device in the last hour",
    status: "in_progress",
    priority: "high",
    owner: "mei",
    due: -2,
    project: "fraud",
    labels: ["feature", "api"],
    description:
      "Use a sliding window. The {{task:latency}} budget leaves about 8 ms for the lookup.",
  },
  {
    key: "latency",
    title: "Keep the risk score under 50 ms at p99",
    status: "in_progress",
    priority: "urgent",
    owner: "sam",
    due: -1,
    project: "fraud",
    labels: ["improvement", "api"],
    comments: [["mei", "p99 is 63 ms in staging. The device lookup takes half of it."]],
  },
  {
    key: "device-id",
    title: "Collect a device fingerprint with consent",
    status: "accepted",
    priority: "high",
    owner: "mei",
    project: "fraud",
    labels: ["security", "web"],
  },
  {
    key: "review-queue",
    title: "Queue for payments that need a manual review",
    status: "planned",
    priority: "medium",
    owner: "sam",
    due: 10,
    project: "fraud",
    labels: ["feature"],
  },
  {
    key: "false-positives",
    title: "Report how many good payments were declined",
    status: "backlog",
    priority: "medium",
    project: "fraud",
  },
  {
    key: "ledger-model",
    title: "Agree on the account model",
    status: "in_review",
    priority: "high",
    owner: "sam",
    due: 5,
    project: "ledger",
    description: "The proposal is in {{doc:ledger-design}}. Two open questions are at the end.",
  },
  {
    key: "ledger-backfill",
    title: "Backfill two years of transactions",
    status: "planned",
    priority: "medium",
    owner: "sam",
    due: 40,
    project: "ledger",
    labels: ["api"],
  },
  {
    key: "ledger-dry-run",
    title: "Dry run on a copy of production",
    status: "planned",
    owner: "sam",
    parent: "ledger-backfill",
  },
  {
    key: "ledger-compare",
    title: "Compare balances with the old tables",
    status: "backlog",
    parent: "ledger-backfill",
  },
  {
    key: "partner-auth",
    title: "Choose how partners sign requests",
    status: "backlog",
    priority: "low",
    project: "partner-api",
    labels: ["security", "api"],
  },
  {
    key: "refund-limits",
    title: "Set refund limits per role",
    status: "blocked",
    priority: "low",
    owner: "sam",
    project: "refunds",
  },
  {
    key: "apple-web",
    title: "Apple Pay button on web",
    status: "accepted",
    priority: "high",
    owner: "ada",
    project: "apple-pay",
    labels: ["feature", "web"],
  },
  {
    key: "apple-ios",
    title: "Apple Pay in the iOS SDK",
    status: "accepted",
    priority: "high",
    owner: "mei",
    project: "apple-pay",
    labels: ["feature", "ios"],
  },
  {
    key: "apple-cert",
    title: "Renew the merchant certificate automatically",
    status: "accepted",
    priority: "medium",
    owner: "sam",
    project: "apple-pay",
    labels: ["security"],
  },
  {
    key: "crypto-rates",
    title: "Lock the exchange rate for 15 minutes",
    status: "canceled",
    priority: "low",
    owner: "mei",
    project: "crypto",
  },
  {
    key: "receipts",
    title: "Send receipts in the buyer's language",
    status: "planned",
    priority: "medium",
    owner: "mei",
    due: 7,
    labels: ["improvement", "customer"],
  },
  {
    key: "rotate-keys",
    title: "Rotate the API keys in staging",
    status: "planned",
    priority: "urgent",
    owner: "ada",
    due: 1,
    labels: ["security"],
  },
  {
    key: "webhook-retry",
    title: "Webhooks stop after the third retry",
    status: "in_progress",
    priority: "high",
    owner: "sam",
    due: 3,
    labels: ["bug", "api", "customer"],
  },
  {
    key: "safari-dup",
    title: "Cannot pay on iPhone after an error",
    status: "duplicate",
    duplicateOf: "safari",
    owner: "ada",
    labels: ["bug"],
  },
  {
    key: "onboarding",
    title: "Write the first-week guide for new engineers",
    status: "backlog",
    priority: "none",
  },
  {
    key: "intl",
    title:
      "支持中文收据 - long title that shows how the list, the board, and the detail page cut or wrap text when a Task name does not fit on one line",
    status: "backlog",
    priority: "low",
    owner: "mei",
  },
  {
    key: "removed",
    title: "Try the old PayPal button again",
    status: "backlog",
    deleted: true,
  },
];

export interface DemoDocument {
  readonly key: string;
  readonly title: string;
  readonly icon: string;
  readonly author: Person;
  readonly parent?: string;
  /** Only for top-level documents: a nested one follows its root. */
  readonly project?: string;
  readonly markdown: string;
  readonly deleted?: true;
}

export const DEMO_DOCUMENTS: readonly DemoDocument[] = [
  {
    key: "handbook",
    title: "Payments handbook",
    icon: "compass",
    author: "ada",
    markdown: `Start here. The team is {{person:ada}}, {{person:mei}} and {{person:sam}}.

## How we work

- Every change starts as a Task
- Decisions are written down in a document, not in chat
- Production access needs a second person

## Where to find things

| Topic | Document |
| --- | --- |
| Incidents | {{doc:runbook}} |
| Checkout layout | {{doc:design}} |
| Accounting | {{doc:ledger-design}} |
`,
  },
  {
    key: "runbook",
    title: "Checkout incident runbook",
    icon: "book-open",
    author: "sam",
    parent: "handbook",
    markdown: `> [!WARNING]
> Turn the flag off first. Look for the cause after payments work again.

## First five minutes

1. Open the checkout dashboard
2. Turn off \`checkout_v2\` for the affected merchants
3. Tell support in the incident channel

\`\`\`sh
payctl flags set checkout_v2 --merchant all --off
payctl payments tail --status failed
\`\`\`

## Checklist

- [x] Dashboard link works
- [x] Everyone on call can change flags
- [ ] Drill with support

<details>
<summary>Why a flag and not a deploy</summary>

A rollback takes 11 minutes. The flag takes effect in about 5 seconds.
</details>

---

Known issue: {{task:safari}}.
`,
  },
  {
    key: "on-call",
    title: "On-call rotation",
    icon: "wrench",
    author: "sam",
    parent: "handbook",
    markdown: `| Week | Primary | Secondary |
| --- | --- | --- |
| 1 | {{person:sam}} | {{person:mei}} |
| 2 | {{person:mei}} | {{person:ada}} |
| 3 | {{person:ada}} | {{person:sam}} |

> [!NOTE]
> Swap by editing this table. Nobody has to approve it.
`,
  },
  {
    key: "design",
    title: "One-page checkout: design notes",
    icon: "sparkles",
    author: "mei",
    project: "checkout",
    markdown: `# What changes for buyers

Everything fits on one page. **Pay** is always visible, *also on a phone*.

> Buyers do not want to know how many steps are left. They want to be done.

## Decisions

1. Address before card: shipping changes the total
2. One error at a time, next to its field
3. No account needed

~~A progress bar~~ was removed after the second test.

## Open

- [ ] Right-to-left layout
- [ ] Width of the card field on small phones

Work: {{task:one-page}} in {{project:checkout}}.
`,
  },
  {
    key: "launch",
    title: "Launch plan",
    icon: "rocket",
    author: "ada",
    project: "checkout",
    markdown: `| Stage | Merchants | Go when |
| --- | --- | --- |
| Pilot | 3 | Flag is live |
| Early | 50 | {{task:safari}} is fixed |
| Everyone | 4,200 | {{task:load-test}} passes |

> [!TIP]
> Each stage runs for at least two business days.
`,
  },
  {
    key: "interviews",
    title: "Merchant interviews",
    icon: "folder",
    author: "mei",
    parent: "design",
    markdown: `Seven merchants, 30 minutes each.

- Five lose buyers at the bank redirect
- Three asked for saved cards
- One still needs invoices as PDF
`,
  },
  {
    key: "ledger-design",
    title: "Ledger: account model",
    icon: "layers",
    author: "sam",
    project: "ledger",
    markdown: `Every movement has two entries that add up to zero.

\`\`\`sql
SELECT account_id, SUM(amount) FROM entries GROUP BY account_id;
\`\`\`

## Accounts

- **merchant**: what we owe a merchant
- **clearing**: money the card network has not settled
- **fees**: our revenue

## Open questions

1. Do refunds go through clearing?
2. How long do we keep the old tables?
`,
  },
  {
    key: "retro",
    title: "Apple Pay retrospective",
    icon: "flag",
    author: "ada",
    project: "apple-pay",
    markdown: `**Went well**: the SDK shipped a week early.

**Went badly**: the certificate expired on a Sunday, see {{task:apple-cert}}.
`,
  },
  { key: "untitled", title: "", icon: "file-text", author: "ada", markdown: "" },
  {
    key: "old-notes",
    title: "Old checkout notes",
    icon: "file-text",
    author: "ada",
    markdown: "Kept in Trash so that restore can be tried.",
    deleted: true,
  },
];
