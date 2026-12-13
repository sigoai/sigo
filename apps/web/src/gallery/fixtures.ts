// Static fixtures for Component Gallery (SIGO-136): no core or network calls; snapshots rely solely on literals.
// Time-dependent components read GALLERY_NOW; Playwright pins the page clock to the same instant.

import type { ConversationEntry } from "@sigo/conversations/contract";

/** Fixed "now" for Gallery pages: 2026-11-20 09:30 UTC. */
export const GALLERY_NOW = new Date("2026-11-20T09:30:00Z");

export const galleryDate = (day: number) => new Date(2026, 10, day);

export const GALLERY_TERMINALS = [
  { id: "t1", name: "claude · sigo", space: "Sigo", status: "attention", updated: "2 min ago" },
  { id: "t2", name: "codex · relay", space: "Relay", status: "active", updated: "just now" },
  { id: "t3", name: "zsh · herdr", space: "Herdr", status: "done", updated: "1 hr ago" },
  { id: "t4", name: "opencode · docs", space: "Docs", status: "idle", updated: "Yesterday" },
] as const;

export type GalleryTerminal = (typeof GALLERY_TERMINALS)[number];

export const GALLERY_SPACES = ["Sigo", "Relay", "Herdr", "Docs"] as const;

export const GALLERY_DEVICES = [
  { id: "d1", name: "MacBook Pro", kind: "Computer", lastSeen: "Online" },
  { id: "d2", name: "iPhone", kind: "Phone", lastSeen: "3 min ago" },
  { id: "d3", name: "iPad", kind: "Tablet", lastSeen: "Yesterday" },
] as const;

/** 1×1 transparent PNG so AvatarImage triggers no network request. */
export const GALLERY_AVATAR_SRC =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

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

const TOOL_AT = "2026-12-09T03:00:00.000Z";
const toolAt = (seconds: number) => new Date(Date.parse(TOOL_AT) + seconds * 1000).toISOString();
const commandCall = {
  id: "c",
  kind: "tool_call",
  toolUseId: "t",
  tool: "command",
  name: "Bash",
  text: "pnpm check",
  at: TOOL_AT,
} as const;
const commandFailed = {
  id: "r",
  kind: "tool_result",
  toolUseId: "t",
  status: "failed",
  exitCode: 1,
  text: [
    "> vitest run",
    " FAIL  apps/web/src/ui/chat-thread.test.tsx › shows failed status",
    " FAIL  apps/web/src/ui/chat-thread.test.tsx › keeps interrupted rows collapsed",
    " FAIL  apps/web/src/ui/chat-thread.test.tsx › reads status to screen readers",
    " Tests  3 failed | 409 passed (412)",
  ].join("\n"),
  lineCount: 5,
  at: toolAt(21),
} as const;

/** Transcript entries behind each ChatToolRow board state, with the board's sample content. */
export const GALLERY_CHAT_TOOL_ENTRIES = {
  command: [
    commandCall,
    {
      id: "r",
      kind: "tool_result",
      toolUseId: "t",
      status: "done",
      text: [
        "> eslint . && tsc -b && pnpm boundaries",
        // oxlint-disable-next-line sigo/no-emoji-icon -- Fixture simulates agent tool output text, not a UI icon.
        "  lint        ✓ 0 problems",
        // oxlint-disable-next-line sigo/no-emoji-icon -- Fixture simulates agent tool output text, not a UI icon.
        "  types       ✓ 0 errors",
        // oxlint-disable-next-line sigo/no-emoji-icon -- Fixture simulates agent tool output text, not a UI icon.
        "  boundaries  ✓ 0 violations",
        "> vitest run",
        " Test Files  96 passed (96)",
        "      Tests  412 passed (412)",
      ].join("\n"),
      lineCount: 7,
      at: toolAt(38),
    },
  ],
  commandRunning: [commandCall],
  commandFailed: [commandCall, commandFailed],
  commandInterrupted: [
    commandCall,
    { id: "r", kind: "tool_result", toolUseId: "t", status: "interrupted", text: "", lineCount: 0 },
  ],
  file: [
    { ...commandCall, tool: "file", name: "Read", text: "apps/web/src/ui/chat-thread.tsx" },
    {
      id: "r",
      kind: "tool_result",
      toolUseId: "t",
      status: "done",
      text: [
        'import { ChevronRight } from "lucide-react";',
        "",
        'export type ChatToolStatus = "running" | "done";',
        "",
        "export interface ChatTool {",
        '  kind: "command" | "file" | "thinking";',
        "  label: string;",
        "  summary: string;",
        "}",
      ].join("\n"),
      lineCount: 9,
      firstLine: 12,
      totalLines: 212,
    },
  ],
  edit: [
    { ...commandCall, tool: "edit", name: "Edit", text: "apps/web/src/ui/chat-thread.tsx" },
    {
      id: "r",
      kind: "tool_result",
      toolUseId: "t",
      status: "done",
      text: "",
      lineCount: 0,
      hunks: [
        {
          oldStart: 14,
          newStart: 14,
          lines: [
            '-export type ChatToolStatus = "running" | "done";',
            '+export type ChatToolStatus = "running" | "done" | "failed";',
            " ",
            " export interface ChatTool {",
            '-  kind: "command" | "file" | "thinking";',
            '+  kind: "command" | "file" | "edit" | "search" | "thinking" | "other";',
            "   label: string;",
            "+  status: ChatToolStatus;",
            "+  detail?: string;",
            " }",
          ],
        },
      ],
      added: 4,
      removed: 2,
    },
  ],
  search: [
    { ...commandCall, tool: "search", name: "Grep", text: "ChatTool", scope: "apps/web" },
    {
      id: "r",
      kind: "tool_result",
      toolUseId: "t",
      status: "done",
      text: [
        "apps/web/src/ui/chat-thread.tsx:14:export interface ChatTool {",
        'apps/web/src/ui/chat-thread.tsx:31:  | { kind: "tools"; tools: readonly ChatTool[] }',
        "apps/web/src/ui/chat-thread.tsx:162:function ToolRow({ tool }: { tool: ChatTool }) {",
        'apps/web/src/ui/chat-thread.test.tsx:8:const tool: ChatTool = { kind: "command", … };',
      ].join("\n"),
      lineCount: 4,
    },
  ],
  thinking: [
    {
      id: "k",
      kind: "thinking",
      text: "The failing tests expect a status on every tool row, but the transcript adapter only sets it when a tool result arrives. A tool cut off by an interrupted turn never gets one.\n\nDefault to interrupted when the turn ends without a result, then rerun the three tests.",
    },
  ],
  other: [
    {
      ...commandCall,
      tool: "other",
      name: "WebFetch",
      text: "https://code.claude.com/docs/en/hooks",
      input: [
        { key: "url", value: "https://code.claude.com/docs/en/hooks" },
        { key: "prompt", value: "Which hook events receive session_id?" },
      ],
    },
    {
      id: "r",
      kind: "tool_result",
      toolUseId: "t",
      status: "done",
      text: "Every hook event receives session_id and transcript_path in its JSON input…",
      lineCount: 1,
      at: toolAt(1.2),
    },
  ],
} satisfies Record<string, readonly ConversationEntry[]>;

/** Composer callbacks for Chat gallery states: the toolbar shows `+` as on the ChatComposer board; nothing uploads. */
/** Claude Code's settings as Host daemon reads them (board ChatAgentSettings, decision 0114). */
export const GALLERY_CHAT_SETTINGS = [
  {
    id: "model",
    name: "Model",
    value: "opus",
    label: "Opus 5.5",
    note: "Claude Code also keeps this as its default for new sessions",
    more: { name: "More models in terminal", command: "model" },
    choices: [
      { value: "default", name: "Default", description: "Use the default model" },
      { value: "opus", name: "Opus", description: "Most capable for ambitious work" },
      { value: "sonnet", name: "Sonnet", description: "Most efficient for everyday tasks" },
      { value: "haiku", name: "Haiku", description: "Fastest for quick answers" },
    ],
  },
  {
    id: "effort",
    name: "Effort",
    value: "high",
    note: "For this session only",
    choices: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
      { value: "xhigh", name: "Extra high" },
      { value: "max", name: "Max" },
    ],
  },
];

export const GALLERY_CHAT_COMPOSER = {
  searchFiles: async () => [],
  attachImage: async () => undefined,
  listCommands: async () => [],
  settings: GALLERY_CHAT_SETTINGS,
  onSetting: () => undefined,
  // Board ChatComposer state=usage (decision 0119).
  usage: {
    updated: "Updated 2 min ago",
    windows: [
      { name: "5-hour limit", short: "5-hour", usedPercent: 34, resets: "Resets 3:40 PM" },
      { name: "Weekly limit", short: "weekly", usedPercent: 12, resets: "Resets Mon 9:00 AM" },
    ],
  },
};
