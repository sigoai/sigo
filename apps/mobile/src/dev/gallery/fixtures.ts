// Fixed Gallery data: offline and without core; timestamps are pinned for deterministic screenshots.
import type {
  ChatEntry,
  ChatMessageView,
  ChatReaction,
  ChatReplyRef,
  ChatTimeMark,
  RichBlock,
  TriggerPickerOption,
} from "../../ui/index.ts";

/** "Now": 2026-11-27 10:30 (UTC+8). Used to compute date dividers and relative timestamps. */
export const FIXED_NOW = Date.parse("2026-11-27T02:30:00.000Z");

export const noop = (): void => undefined;
/** Chat send that always goes out. */
export const sent = async (): Promise<boolean> => true;

export const SPACE_NAMES = ["herdbeat", "sigo-web", "relay", "notes"] as const;

/** Primary Space used across headings, rows, and cards. */
export const SPACE = SPACE_NAMES[0];

/** Key labels for the terminal key bar (kept verbatim). */
export const KEY_LABELS = ["esc", "ctrl", "tab"] as const;

export const FILTER_OPTIONS = [
  { value: "all", label: "All" },
  { value: "attention", label: "Needs you" },
  { value: "active", label: "In progress" },
  { value: "done", label: "Done" },
] as const;

export type FilterValue = (typeof FILTER_OPTIONS)[number]["value"];

export const MENU_OPTIONS = [
  { value: "recent", label: "Recent activity" },
  { value: "name", label: "Name" },
  { value: "status", label: "Status" },
] as const;

export type MenuValue = (typeof MENU_OPTIONS)[number]["value"];

export const QR_VALUE = "sigo://add-device?code=GALLERY-FIXTURE-0001";

export const REQUEST_TEXT = "claude wants to run pnpm check and needs your approval.";

const paragraph = (text: string): RichBlock => ({
  kind: "paragraph",
  inlines: [{ kind: "text", text }],
});

export const RICH_TEXT: readonly RichBlock[] = [
  { kind: "heading", inlines: [{ kind: "text", text: "Changes in this round" }] },
  {
    kind: "paragraph",
    inlines: [
      { kind: "text", text: "Connected " },
      { kind: "bold", text: "Gallery" },
      { kind: "text", text: " to dev builds; see " },
      {
        kind: "entity",
        text: "Design Index",
        entity: { kind: "link", start: 0, end: 12, href: "https://example.com/design" },
      },
      { kind: "text", text: "." },
    ],
  },
  {
    kind: "list",
    ordered: true,
    items: [
      { marker: "1", inlines: [{ kind: "text", text: "Component × state" }] },
      { marker: "2", inlines: [{ kind: "text", text: "Light and dark themes" }] },
    ],
  },
  {
    kind: "table",
    align: ["left", "right"],
    header: [[{ kind: "text", text: "Platform" }], [{ kind: "text", text: "Status" }]],
    rows: [
      [[{ kind: "text", text: "iOS" }], [{ kind: "text", text: "Verified" }]],
      [[{ kind: "text", text: "Android" }], [{ kind: "text", text: "Unverified" }]],
    ],
  },
];

export const REACTIONS: readonly ChatReaction[] = [
  { emoji: "👍", count: 3, mine: true },
  { emoji: "🎉", count: 1, mine: false },
];

export const REPLY_REF: ChatReplyRef = {
  id: "m-1",
  authorId: "claude",
  excerpt: "Approval needed for pnpm check.",
  removed: false,
};

export const REMOVED_REPLY_REF: ChatReplyRef = {
  id: null,
  authorId: "claude",
  excerpt: null,
  removed: true,
};

export const TIME_MARK_TODAY: ChatTimeMark = {
  messageId: "m-1",
  iso: "2026-11-27T01:05:00.000Z",
  withDay: false,
};

export const TIME_MARK_EARLIER: ChatTimeMark = {
  messageId: "m-0",
  iso: "2026-11-20T09:00:00.000Z",
  withDay: true,
};

function message(overrides: Partial<ChatMessageView> & Pick<ChatMessageView, "id">) {
  const base: ChatMessageView = {
    id: overrides.id,
    seq: 1,
    author: { kind: "bot", id: "claude" },
    content: [{ type: "text", text: [paragraph("All tests passed.")] }],
    replyTo: null,
    reactions: [],
    status: "sent",
    edited: false,
    removed: null,
    underReview: null,
    createdAt: "2026-11-27T01:05:00.000Z",
  };
  return { ...base, ...overrides };
}

export const MESSAGES = {
  theirs: message({ id: "m-theirs", reactions: REACTIONS }),
  mine: message({
    id: "m-mine",
    author: { kind: "human", id: "me" },
    content: [{ type: "text", text: [paragraph("Sounds good, keep going.")] }],
    replyTo: REPLY_REF,
  }),
  rich: message({ id: "m-rich", content: [{ type: "text", text: RICH_TEXT }] }),
  sending: message({
    id: "m-sending",
    author: { kind: "human", id: "me" },
    status: "sending",
    content: [{ type: "text", text: [paragraph("Sending message.")] }],
  }),
  failed: message({
    id: "m-failed",
    author: { kind: "human", id: "me" },
    status: "failed",
    content: [{ type: "text", text: [paragraph("This message failed to send.")] }],
  }),
  streaming: message({ id: "m-streaming", status: "streaming", edited: true }),
  removed: message({ id: "m-removed", removed: "author" }),
  card: message({
    id: "m-card",
    content: [{ type: "card", kind: "request", payload: { text: REQUEST_TEXT } }],
  }),
} as const satisfies Record<string, ChatMessageView>;

export const TRIGGER_OPTIONS: readonly TriggerPickerOption[] = [
  { id: "claude", label: "claude", hint: "Current agent", selected: true },
  { id: "codex", label: "codex", hint: "Backup agent" },
  { id: "shell", label: "shell", hint: "Unavailable", disabled: true, note: "Core offline" },
];

/** Default chat entries for the IOSChat board. */
export const CHAT_THREAD_ENTRIES = [
  { kind: "separator", id: "sep", label: "New chat", time: "10:12" },
  {
    kind: "user",
    id: "u1",
    text: "Wrap up SIGO-13: merge remaining tickets, run check, and verify acceptance.",
  },
  {
    kind: "agent",
    id: "a1",
    spans: [
      "Merged SIGO-22 into the integration branch ",
      { code: "5a993123" },
      "; two review passes in progress.",
    ],
  },
  {
    kind: "tools",
    id: "tools",
    tools: [
      {
        id: "check",
        kind: "command",
        label: "pnpm check",
        summary: "412 passed · 0 failed",
        status: "done",
      },
      { id: "read", kind: "file", label: "Read", summary: "acceptance.md", status: "done" },
      { id: "think", kind: "thinking", label: "Thinking · 12s" },
    ],
  },
  {
    kind: "agent",
    id: "a2",
    spans: [
      "All four sub-tickets are done. Ready to check off SIGO-13 acceptance; Android was verified up to pairing, while observing / take control / input were not tested on device.",
    ],
  },
] as const;

/** IOSChat scene=tools (decisions 0094, 0098): a failed command opened inline, an edit, a search, a running command. */
export const CHAT_THREAD_TOOLS = [
  { kind: "user", id: "u1", text: "Run the Codex rollout tests and fix whatever fails." },
  { kind: "markdown", id: "m1", text: "One test failed. Fixing the fixture and running it again." },
  {
    kind: "tools",
    id: "tools",
    tools: [
      {
        id: "vitest",
        kind: "command",
        label: "pnpm vitest run",
        summary: "1 failed · 411 passed",
        status: "failed",
        defaultExpanded: true,
        block: {
          label: "Command output",
          lines: [
            { parts: [{ text: "FAIL  src/codex-rollout.test.ts > reads spawn_agent calls" }] },
            { parts: [{ text: "AssertionError: expected 2 to be 3", tone: "danger" }] },
            { parts: [{ text: " ❯ src/codex-rollout.test.ts:48:21" }] },
            ...Array.from({ length: 45 }, (_, index) => ({
              parts: [{ text: `   at runSuite (runner.ts:${index + 12}:7)` }],
            })),
          ],
          lead: "Exit 1",
        },
      },
      {
        id: "edit",
        kind: "edit",
        label: "Edit",
        summary: "codex-rollout.ts",
        counts: { added: 4, removed: 2 },
        status: "done",
        block: {
          label: "File changes",
          lines: [],
          open: { file: "codex-rollout.ts", diff: true },
        },
      },
      {
        id: "search",
        kind: "search",
        label: "Search",
        summary: "spawn_agent · 6 files",
        status: "done",
      },
      {
        id: "rerun",
        kind: "command",
        label: "pnpm vitest run",
        summary: "12 s",
        status: "running",
      },
    ],
  },
] as const satisfies readonly ChatEntry[];

/** IOSChat scene=subagents (decisions 0089, 0094): two background subagents and the finish notice one points to. */
export const CHAT_THREAD_SUBAGENTS = [
  {
    kind: "user",
    id: "u1",
    text: "Map the transcript records and review ChatThread against its board, in the background.",
  },
  {
    kind: "markdown",
    id: "m1",
    text: "Both checks run in the background. I'll merge once they report.",
  },
  {
    kind: "subagent",
    id: "explore",
    agent: {
      type: "Explore",
      task: "Find every record kind in transcripts",
      toolCount: 9,
      durationMs: 120_000,
      meta: "Background · 9 tools · 2 m",
      status: "running",
      background: true,
      activity: { verb: "Read", subject: "…/subagents/agent-a3f.jsonl" },
      tools: [],
    },
  },
  {
    kind: "subagent",
    id: "review",
    agent: {
      type: "Review",
      task: "Check ChatThread against its board",
      meta: "Background · 4 tools · 1 m 12 s",
      status: "done",
      background: true,
      finished: { time: "12:48", notice: "review-done" },
      tools: [
        { id: "r1", label: "Read", summary: "ChatThread.tsx", status: "done" },
        { id: "r2", label: "Read", summary: "IOSChat.dc.html", status: "done" },
        { id: "r3", label: "Ran", command: "rg -n toolRow", summary: "6 matches", status: "done" },
        { id: "r4", label: "Read", summary: "ChatComposer.tsx", status: "done" },
      ],
      result: "No mismatches in the tool rows.",
    },
  },
  { kind: "markdown", id: "m2", text: "Meanwhile, the composer spec is updated." },
  {
    kind: "notice",
    id: "review-done",
    text: "Review finished",
    detail: "in the background, 1 m 12 s",
    time: "12:48",
    tone: "done",
    preview:
      "No mismatches in the tool rows. The composer keeps the capsule radius after it grows past two lines; see ChatComposer.tsx line 88.",
  },
] as const satisfies readonly ChatEntry[];

/** IOSChat scene=blocks (decisions 0089, 0094): a compaction divider, then a heading, code and a table that scroll sideways. */
export const CHAT_THREAD_BLOCKS = [
  {
    kind: "compaction",
    id: "compacted",
    text: "Kept: the settled request card design and the open review comments.",
    time: "11:40",
  },
  { kind: "user", id: "u1", text: "[Image 1] Make @RequestCard.dc.html match this screenshot." },
  {
    kind: "markdown",
    id: "m1",
    text: [
      "### Settled state",
      "",
      "The card keeps the question and says where it was answered:",
      "",
      "```tsx",
      'if (settled) return <SettledHeader by="iPhone" at={answeredAt} />;',
      "return <Options options={options} />;",
      "```",
      "",
      "| State | Header | Body |",
      "| --- | --- | --- |",
      "| Waiting | Needs you | Options |",
      "| Answered | Answered on iPhone | Chosen option |",
    ].join("\n"),
  },
] as const satisfies readonly ChatEntry[];

/** Request card fixture (RequestCard board): waited 4 min with 1 more waiting. */
export const CHAT_REQUEST = {
  waitedSince: FIXED_NOW - 4 * 60_000,
  now: FIXED_NOW,
  question: 'Mark them as "unverified items" and advance to done?',
  others: 1,
} as const;

export const CHAT_REQUEST_OPTIONS = [
  { key: "1", text: "Mark as unverified, advance to done" },
  { key: "2", text: "Wait for me to finish testing on Android" },
  { key: "3", text: "Other reply…" },
] as const;
