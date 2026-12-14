import { GALLERY_NOW } from "./fixtures-shell.ts";

/** Default chat entries from the ChatThread board script. */
export const GALLERY_CHAT_ENTRIES = [
  { kind: "separator", id: "sep", label: "New conversation", time: "10:12" },
  {
    kind: "user",
    id: "u1",
    text: "Wrap up SIGO-13: merge the remaining sub-tickets, run check, then tick acceptance in the issue tracker.",
  },
  {
    kind: "agent",
    id: "a1",
    spans: [
      "SIGO-22 merged into the integration branch ",
      { code: "5a993123" },
      ". Standards and Spec reviews are running in parallel.",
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
        // oxlint-disable-next-line sigo/no-emoji-icon -- Fixture simulates agent tool output text, not a UI icon.
        summary: "lint ✓ · types ✓ · boundaries ✓ · 412 passed",
        status: "done",
      },
      { id: "read", kind: "file", label: "Read", summary: "docs/agents/acceptance.md · 128 lines" },
      { id: "think", kind: "thinking", label: "Thinking · 12 s" },
    ],
  },
  {
    kind: "checklist",
    id: "tickets",
    title: "All four sub-tickets are done:",
    items: [
      { id: "SIGO-19", label: "mobile forms" },
      { id: "SIGO-20", label: "mobile overlays" },
      { id: "SIGO-21", label: "mobile display" },
      { id: "SIGO-22", label: "completeness" },
    ],
  },
  {
    kind: "agent",
    id: "a2",
    spans: [
      "Ready to tick SIGO-13 acceptance in the issue tracker. Android verified only up to the pairing page; observing, take control and input not yet tested on a real device.",
    ],
  },
] as const;

/** Request card fixture (RequestCard board): waited 4 min, 1 more needs you. */
export const GALLERY_REQUEST = {
  waitedSince: GALLERY_NOW.getTime() - 4 * 60_000,
  now: GALLERY_NOW.getTime(),
  question: 'Mark them as "unverified items" and advance to done?',
} as const;

export const GALLERY_REQUEST_OPTIONS = [
  { key: "1", text: "Mark as unverified, advance to done" },
  { key: "2", text: "Wait for me to finish testing on Android" },
  { key: "3", text: "Other reply…" },
] as const;

/** RequestCard `requestMode=question` (decision 0119): Claude Code's question tool, in its own words. */
export const GALLERY_REQUEST_QUESTION = {
  header: "Acceptance",
  options: [
    {
      key: "1",
      text: "Mark as unverified, advance to done",
      description: "Android checks stay open as unverified items; the ticket moves to done now.",
    },
    {
      key: "2",
      text: "Wait for Android testing",
      description:
        "Keep the ticket in review until observing, take control and input are tested on a device.",
    },
    { key: "3", text: "Other reply…", opensTerminal: true },
  ],
} as const;

/** ChatBlocks `markdown` (decision 0089): the board's answer, as the Markdown an agent would write. */
export const GALLERY_CHAT_BLOCKS_MARKDOWN = [
  { kind: "user", id: "u", text: "Why do tool rows lose their status after I press esc?" },
  {
    kind: "markdown",
    id: "a",
    text: [
      "Found it. The transcript adapter drops `tool_result` blocks that arrive after an interrupt, so the row never gets a status. The mapping rules are in [ADR-0012](https://example.com/adr-0012).",
      "## What changed",
      "- A turn that ends without a result marks its tools `interrupted`\n- `is_error` results map to `failed`",
      '```ts\nfunction toolStatus(result: ToolResult | undefined) {\n  if (!result) return "interrupted";\n  return result.is_error ? "failed" : "done";\n}\n```',
      "| Status | Dot | Reaches Inbox |\n| --- | --- | --- |\n| Running | Amber | No |\n| Failed | Danger | No |\n| Interrupted | Hollow ring | No |",
      "> Interrupted is not an error: you stopped the turn.",
      "1. Run `pnpm check`\n2. Tick acceptance in SIGO-490",
    ].join("\n\n"),
  },
] as const;

/** ChatBlocks `notices`: the compaction boundary between two turns. */
export const GALLERY_CHAT_BLOCKS_NOTICES = [
  {
    kind: "markdown",
    id: "a1",
    text: "Transcript adapter and hook are merged. Moving on to the tool rows.",
  },
  {
    kind: "compaction",
    id: "c",
    time: "12:40",
    text: "Working on the SIGO-490 Chat view. Done: transcript adapter, `useConversation` hook. Next: tool row states and failure copy. The user wants danger, not Needs you, for failed tools.",
  },
  { kind: "user", id: "u", text: "Keep going with the tool rows" },
  { kind: "markdown", id: "a2", text: "Adding the failed state to `ToolRow`, starting with" },
  { kind: "notice", id: "n", text: "Interrupted", tone: "stopped", time: "12:44" },
  { kind: "user", id: "u2", text: "Use danger for the dot, not the attention colour" },
  { kind: "command", id: "m", command: "/model", output: "Set model to Opus 5.5", time: "12:46" },
] as const;

/** ChatBlocks `block=attachments` (decision 0089): `@` files as chips, images Chat sent as thumbnails above the bubble. */
export const GALLERY_CHAT_BLOCKS_ATTACHMENTS = [
  {
    kind: "user",
    id: "u1",
    text: "Compare @apps/web/src/ui/chat-thread.tsx with @docs/design/ChatThread.dc.html and list what the board has that the code doesn't.",
  },
  {
    kind: "agent",
    id: "a",
    spans: [
      "The board has failed and interrupted tool rows and a designed expanded body; the code renders only finished rows and raw text when expanded.",
    ],
  },
  {
    kind: "user",
    id: "u2",
    text: "'/Users/me/.local/state/herdr-core/default/files/t70/sigo-chat.png' '/Users/me/.local/state/herdr-core/default/files/t70/sigo-chat-2.png' The tool row clips here, in both themes.",
  },
] as const;

/** ChatBlocks `block=turn` (decision 0102): a finished turn, its work folded above the answer. */
export const GALLERY_CHAT_BLOCKS_TURN = [
  {
    kind: "user",
    id: "u",
    text: "Find why tool rows lose their status after a reload, and fix it.",
    time: "09:42",
  },
  {
    kind: "work",
    id: "w",
    label: "Worked for 4m 12s",
    entries: [
      {
        kind: "tools",
        id: "t",
        tools: [
          {
            id: "r",
            kind: "file",
            label: "Read",
            summary: "chat-tools.ts · 212 lines",
            status: "done",
          },
          {
            id: "c",
            kind: "command",
            label: "pnpm vitest run chat-tools",
            summary: "3 failed",
            status: "done",
          },
        ],
      },
    ],
  },
  {
    kind: "markdown",
    id: "a",
    text: "Fixed. The transcript adapter set a status only when a tool result arrived, so a call cut off by a reload had none. It now reads as `interrupted`, and the three failing tests pass.",
    time: "09:46",
    answer: true,
  },
] as const;

const REVIEW_NESTED = [
  {
    id: "r1",
    label: "Read",
    summary: "apps/web/src/ui/chat-thread.tsx · 212 lines",
    status: "done",
  },
  {
    id: "r2",
    label: "Read",
    summary: "docs/design/ChatThread.dc.html · 102 lines",
    status: "done",
  },
  {
    id: "r3",
    label: "rg -n requestMode apps/web",
    summary: "9 matches",
    status: "done",
    mono: true,
  },
  {
    id: "r4",
    label: "Read",
    summary: "apps/web/src/ui/chat-tool-row.tsx · 319 lines",
    status: "done",
  },
  {
    id: "r5",
    label: "pnpm vitest run chat-thread",
    summary: "20 passed",
    status: "done",
    mono: true,
  },
  {
    id: "r6",
    label: "Read",
    summary: "docs/design/ChatToolRow.dc.html · 88 lines",
    status: "done",
  },
] as const;
const REVIEW_RESULT =
  "Board and code match except the tool row: the code has no failed or interrupted state, and expanded rows show raw text instead of a code surface.";

/** ChatBlocks `block=subagent` (decision 0089): one subagent running, one finished and opened. */
export const GALLERY_CHAT_BLOCKS_SUBAGENT = [
  { kind: "markdown", id: "a1", text: "Splitting the audit across two subagents." },
  {
    kind: "subagent",
    id: "g1",
    agent: {
      type: "Explore",
      task: "Find every record kind Claude Code writes to transcripts",
      meta: "4 tools · 31 s",
      status: "running",
      activity: { verb: "Search", subject: '"type": in ~/.claude/projects' },
      tools: REVIEW_NESTED.slice(0, 4),
    },
  },
  {
    kind: "subagent",
    id: "g2",
    agent: {
      type: "Review",
      task: "Check ChatThread against its board",
      meta: "6 tools · 1 m 12 s",
      status: "done",
      defaultExpanded: true,
      tools: REVIEW_NESTED,
      result: REVIEW_RESULT,
    },
  },
] as const;

/** ChatBlocks `block=background`: two background subagents, the finished one pointing down to its notice. */
export const GALLERY_CHAT_BLOCKS_BACKGROUND = [
  {
    kind: "markdown",
    id: "a1",
    text: "Starting two background agents. I'll keep going on the tool rows meanwhile.",
  },
  {
    kind: "subagent",
    id: "g1",
    agent: {
      type: "Explore",
      task: "Find every record kind Claude Code writes to transcripts",
      meta: "Background · 9 tools · 2 m",
      toolCount: 9,
      durationMs: 120_000,
      status: "running",
      background: true,
      activity: { verb: "Read", subject: "subagents/agent-a443.meta.json" },
      tools: REVIEW_NESTED,
    },
  },
  {
    kind: "subagent",
    id: "g2",
    agent: {
      type: "Review",
      task: "Check ChatThread against its board",
      meta: "Background · 6 tools · 1 m 12 s",
      status: "done",
      background: true,
      finished: { time: "12:48", notice: "n" },
      tools: REVIEW_NESTED,
      result: REVIEW_RESULT,
    },
  },
  { kind: "markdown", id: "a2", text: "Meanwhile, the failed state goes into `ToolRow`." },
  {
    kind: "tools",
    id: "t",
    tools: [
      {
        id: "e",
        kind: "edit",
        label: "Edit",
        summary: "apps/web/src/ui/chat-thread.tsx",
        counts: { added: 4, removed: 2 },
        status: "done",
      },
    ],
  },
  {
    kind: "notice",
    id: "n",
    text: "Review finished",
    detail: "in the background, 1 m 12 s",
    preview: REVIEW_RESULT,
    tone: "done",
    time: "12:48",
  },
  {
    kind: "markdown",
    id: "a3",
    text: "Review confirms the gap I'm fixing. Interrupted comes next.",
  },
] as const;
