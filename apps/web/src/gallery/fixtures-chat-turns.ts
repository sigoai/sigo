import type { ChatEntry, ChatTool } from "@sigo/conversations/headless";

/** ChatBlocks `block=detailed` (decision 0150): Detailed opens the thinking and every call to its result. */
export const GALLERY_CHAT_BLOCKS_DETAILED = [
  {
    kind: "user",
    id: "u",
    text: "Find why tool rows lose their status after a reload, and fix it.",
  },
  {
    kind: "tools",
    id: "k",
    fold: false,
    tools: [
      {
        id: "k",
        kind: "thinking",
        label: "Thought for 8s",
        thoughts: [
          "A call's status comes from its result. If the session reloads before the result arrives, nothing sets it, so the row has none. Check where the adapter reads results.",
        ],
        defaultExpanded: true,
      },
    ],
  },
  { kind: "markdown", id: "m", text: "Looking at where the adapter sets a call's status." },
  {
    kind: "tools",
    id: "t",
    fold: false,
    tools: [
      {
        id: "r",
        kind: "file",
        label: "Read",
        summary: "contexts/conversations/src/server/claude-tools.ts",
        status: "done",
        block: { label: "File excerpt", lines: [{ parts: [{ text: "307 lines" }] }] },
        defaultExpanded: true,
      },
      {
        id: "s",
        kind: "search",
        label: "Search",
        summary: "toolStatus",
        status: "done",
        block: { label: "Search results", lines: [{ parts: [{ text: "4 matches in 2 files" }] }] },
        defaultExpanded: true,
      },
      {
        id: "c1",
        kind: "command",
        label: "pnpm vitest run claude-transcript",
        summary: "Exit 1",
        status: "failed",
        block: {
          label: "Command output",
          lines: [
            { parts: [{ text: "FAIL  claude-transcript.server.test.ts (3 failed)" }] },
            { parts: [{ text: "Tests  3 failed | 41 passed (44)" }] },
          ],
        },
        defaultExpanded: true,
      },
      {
        id: "c2",
        kind: "command",
        label: "pnpm vitest run claude-transcript",
        summary: "",
        status: "done",
        block: { label: "Command output", lines: [{ parts: [{ text: "Tests  44 passed (44)" }] }] },
        defaultExpanded: true,
      },
    ],
  },
  {
    kind: "markdown",
    id: "a",
    text: "Fixed. The transcript adapter set a status only when a tool result arrived, so a call cut off by a reload had none. It now reads as `interrupted`, and the three failing tests pass.",
    time: "09:46",
    answer: true,
    worked: "Worked 4m 12s",
  },
] as const;

/** What the board's finished turn changed: the latest turn, so its card offers Undo (decision 0150). */
export const GALLERY_CHAT_CHANGES: ChatEntry = {
  kind: "changes",
  id: "changes",
  files: [
    { path: "apps/web/src/ui/chat-thread.tsx", added: 4, removed: 2 },
    { path: "contexts/conversations/src/headless/chat-entries.ts", added: 14, removed: 2 },
  ],
  added: 18,
  removed: 4,
  undo: true,
};

/** The run in progress the live row opens to, one row per call (ChatThread board, decision 0150). */
export const GALLERY_CHAT_RUN_CALLS: readonly ChatTool[] = [
  {
    id: "read",
    kind: "file",
    label: "Read",
    summary: "contexts/conversations/src/headless/chat-entries.ts",
    status: "done",
  },
  { id: "search", kind: "search", label: "Search", summary: "workedFor", status: "done" },
];
