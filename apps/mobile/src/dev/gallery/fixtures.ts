// Fixed Gallery data: offline and without core; timestamps are pinned for deterministic screenshots.
import type {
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
        done: true,
      },
      { id: "read", kind: "file", label: "Read", summary: "acceptance.md" },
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
