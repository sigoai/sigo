import type { ConversationEntry } from "@sigo/conversations/contract";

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
      at: "2026-12-09T03:00:00.000Z",
    },
    // The record after it bounds how long the agent thought: "Thought for 12s" (decision 0151).
    {
      id: "k-next",
      kind: "assistant",
      text: "Defaulting to interrupted.",
      at: "2026-12-09T03:00:12.000Z",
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
