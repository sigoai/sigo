import { mount, Storage, View } from "nsh";
import { Window } from "nsh/desktop";

import { ChatRowView } from "../ChatRowView.tsx";
import type { ChatDetailMode, ChatRowVm } from "../types.ts";

export const FIXTURE_BOARD = "ChatBlocks";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 640, height: 580 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { block: "markdown" },
  { block: "attachments" },
  { block: "notices" },
  { block: "subagent" },
  { block: "background" },
  { block: "turn" },
  { block: "detailed" },
] as const;

async function readBlock(): Promise<string> {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    if (!raw) return "markdown";
    const parsed = JSON.parse(raw) as { block?: string };
    return parsed.block ?? "markdown";
  } catch {
    // Fall back to markdown when fixture storage is absent.
    return "markdown";
  }
}

const block = await readBlock();

function makeRow(partial: Partial<ChatRowVm> & { id: string }): ChatRowVm {
  return {
    kind: "message",
    role: "assistant",
    title: "",
    what: "",
    text: "",
    output: "",
    file: null,
    diffPatch: null,
    diffAdded: 0,
    diffRemoved: 0,
    toolKind: null,
    status: "done",
    streaming: false,
    exitCode: null,
    durationMs: null,
    failedCount: 0,
    groupedTools: [],
    planTasks: [],
    ...partial,
  };
}

function rowsForBlock(kind: string): ChatRowVm[] {
  if (kind === "attachments") {
    return [
      makeRow({
        id: "att-1",
        role: "user",
        text: "Compare chat-thread.tsx with ChatThread.dc.html and list what is missing.",
        imageLabels: ["Screenshot 1", "Screenshot 2"],
      }),
      makeRow({
        id: "att-2",
        text: "The board has failed and interrupted tool rows and a designed expanded body.",
      }),
    ];
  }
  if (kind === "notices") {
    return [
      makeRow({
        id: "n1",
        text: "Transcript adapter and hook are merged. Moving on to tool rows.",
      }),
      makeRow({
        id: "n2",
        kind: "notice",
        title: "Context compacted",
        what: "from 120k tokens · 12:40",
      }),
      makeRow({ id: "n3", kind: "notice", title: "Stopped" }),
      makeRow({
        id: "n4",
        kind: "notice",
        title: "API error",
        what: "Overloaded · Retrying in 8s",
      }),
      makeRow({ id: "n5", kind: "notice", title: "/model", what: "Set model to Opus 5.5" }),
    ];
  }
  if (kind === "subagent" || kind === "background") {
    return [
      makeRow({ id: "s1", text: "Splitting the audit across two subagents." }),
      makeRow({
        id: "s2",
        kind: "subagent",
        status: "running",
        subagentName: "Explore",
        subagentTask: "Find every record kind Claude Code writes to transcripts",
        subagentMeta: kind === "background" ? "Background · 9 tools · 2m" : "4 tools · 31s",
      }),
      makeRow({
        id: "s3",
        kind: "subagent",
        status: "done",
        subagentName: "Review",
        subagentTask: "Check ChatThread against its board",
        subagentMeta: "6 tools · 1m 12s",
        subagentResult:
          "Board and code match except the tool row: failed and interrupted states are now covered.",
      }),
    ];
  }
  if (kind === "turn" || kind === "detailed") {
    return [
      makeRow({
        id: "t1",
        role: "user",
        text: "Find why tool rows lose their status after a reload, and fix it.",
        timestamp: "09:42",
      }),
      makeRow({
        id: "t2",
        kind: "thinking",
        toolKind: "thinking",
        title: "Thought for 8s",
        text: "A call's status comes from its result. If the session reloads before the result arrives, default to interrupted.",
        durationMs: 8000,
      }),
      makeRow({ id: "t3", text: "Looking at where the adapter sets a call's status." }),
      makeRow({
        id: "t4",
        kind: "tool_group",
        title: "Ran 3 commands, read 2 files, searched 1 pattern",
        failedCount: 1,
        groupedTools: [
          {
            id: "c1",
            toolUseId: "u1",
            toolKind: "command",
            name: "Bash",
            title: "Ran pnpm vitest",
            what: "pnpm vitest run",
            text: "pnpm vitest run",
            output: "3 failed | 409 passed",
            file: null,
            diffPatch: null,
            diffAdded: 0,
            diffRemoved: 0,
            status: "failed",
            exitCode: 1,
            lineCount: 2,
            durationMs: 4200,
          },
        ],
      }),
      makeRow({
        id: "t5",
        text: "Fixed. Calls cut off by a reload now read as `interrupted`, and the three failing tests pass.",
        timestamp: "09:46",
        workedDuration: "4m 12s",
      }),
    ];
  }
  return [
    makeRow({
      id: "m1",
      role: "user",
      text: "Why do tool rows lose their status after I press esc?",
    }),
    makeRow({
      id: "m2",
      text: "Found it. The transcript adapter drops `tool_result` blocks that arrive after an interrupt.\n\n## What changed\n\n- A turn that ends without a result marks its tools `interrupted`\n- `is_error` results map to `failed`\n\n```ts\nexport type ChatToolStatus = 'running' | 'done' | 'failed' | 'interrupted';\n```",
    }),
  ];
}

const rows = rowsForBlock(block);
const detailMode: ChatDetailMode = block === "detailed" ? "detailed" : "normal";
const expandedIds = new Set<string>(block === "subagent" ? ["s3"] : []);

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} title="ChatBlocks" defaultSize={FIXTURE_SIZE}>
    <View class="flex-1 bg-surface-pane py-4 gap-2">
      {rows.map((row) => (
        <ChatRowView
          row={() => row}
          expandedIds={() => expandedIds}
          detailMode={() => detailMode}
          copiedRowId={() => null}
          onToggleExpand={() => {}}
          onCopyText={() => {}}
        />
      ))}
    </View>
  </Window>
));
