import { mount, Storage, View } from "nsh";
import { Window } from "nsh/desktop";

import { ChatToolRow } from "../ChatToolRow.tsx";
import type { ChatRowVm } from "../types.ts";

export const FIXTURE_BOARD = "ChatToolRow";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 640, height: 360 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { kind: "command", status: "done", expanded: "false" },
  { kind: "file", status: "done", expanded: "false" },
  { kind: "edit", status: "done", expanded: "false" },
  { kind: "search", status: "done", expanded: "false" },
  { kind: "thinking", status: "done", expanded: "false" },
  { kind: "other", status: "done", expanded: "false" },
  { kind: "command", status: "running", expanded: "false" },
  { kind: "command", status: "failed", expanded: "false" },
  { kind: "command", status: "interrupted", expanded: "false" },
  { kind: "command", status: "done", expanded: "true" },
  { kind: "file", status: "done", expanded: "true" },
  { kind: "edit", status: "done", expanded: "true" },
  { kind: "search", status: "done", expanded: "true" },
  { kind: "thinking", status: "done", expanded: "true" },
  { kind: "other", status: "done", expanded: "true" },
  { kind: "command", status: "failed", expanded: "true" },
] as const;

interface FixtureState {
  readonly kind: string;
  readonly status: string;
  readonly expanded: boolean;
}

async function readState(): Promise<FixtureState> {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    if (!raw) return { kind: "command", status: "done", expanded: false };
    const parsed = JSON.parse(raw) as {
      kind?: string;
      status?: string;
      expanded?: string | boolean;
    };
    return {
      kind: parsed.kind ?? "command",
      status: parsed.status ?? "done",
      expanded: parsed.expanded === true || parsed.expanded === "true",
    };
  } catch {
    // Fall back to default state when fixture storage is absent.
    return { kind: "command", status: "done", expanded: false };
  }
}

const current = await readState();

const EDIT_PATCH = [
  "--- a/apps/web/src/ui/chat-thread.tsx",
  "+++ b/apps/web/src/ui/chat-thread.tsx",
  "@@ -14,7 +14,9 @@",
  '-export type ChatToolStatus = "running" | "done";',
  '+export type ChatToolStatus = "running" | "done" | "failed";',
  " ",
  " export interface ChatTool {",
  '-  kind: "command" | "file" | "thinking";',
  '+  kind: "command" | "file" | "edit" | "search" | "thinking" | "other";',
  "   label: string;",
  "+  status: ChatToolStatus;",
  " }",
].join("\n");

const row: ChatRowVm = {
  id: "tool-row-fixture",
  kind: current.kind === "thinking" ? "thinking" : "tool",
  role: "tool",
  title:
    current.kind === "thinking" ? "Thought for 12s" : current.kind === "other" ? "WebFetch" : "",
  what:
    current.kind === "command"
      ? "pnpm check"
      : current.kind === "file"
        ? "apps/web/src/ui/chat-thread.tsx · 212 lines"
        : current.kind === "edit"
          ? "apps/web/src/ui/chat-thread.tsx"
          : current.kind === "search"
            ? '"ChatTool" in apps/web · 7 matches in 3 files'
            : current.kind === "other"
              ? "code.claude.com/docs/en/hooks · 200 · 18 KB"
              : "",
  text:
    current.kind === "thinking"
      ? "The failing tests expect a status on every tool row, but the transcript adapter only sets it when a tool result arrives."
      : current.kind === "command"
        ? "pnpm check"
        : "",
  output:
    current.kind === "command"
      ? current.status === "failed"
        ? "FAIL apps/web/src/ui/chat-thread.test.tsx\nTests 3 failed | 409 passed (412)"
        : "lint 0 problems\ntypes 0 errors\nTests 412 passed (412)"
      : current.kind === "file"
        ? 'import { ChevronRight } from "lucide-react";\nexport type ChatToolStatus = "running" | "done";'
        : current.kind === "search"
          ? "apps/web/src/ui/chat-thread.tsx · 4\napps/web/src/ui/chat-thread.test.tsx · 2"
          : "Every hook event receives session_id and transcript_path in its JSON input.",
  file:
    current.kind === "file" || current.kind === "edit" ? "apps/web/src/ui/chat-thread.tsx" : null,
  diffPatch: current.kind === "edit" ? EDIT_PATCH : null,
  diffAdded: current.kind === "edit" ? 4 : 0,
  diffRemoved: current.kind === "edit" ? 2 : 0,
  toolKind: current.kind,
  status: current.status,
  streaming: current.status === "running",
  exitCode: current.kind === "command" ? (current.status === "failed" ? 1 : 0) : null,
  durationMs: current.kind === "thinking" ? 12000 : 38000,
  failedCount: current.status === "failed" ? 1 : 0,
  groupedTools: [],
  planTasks: [],
};

const expandedIds = new Set<string>(current.expanded ? [row.id] : []);

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} title="ChatToolRow" defaultSize={FIXTURE_SIZE}>
    <View class="flex-1 bg-surface-card px-5 py-4">
      <ChatToolRow
        row={() => row}
        expandedIds={() => expandedIds}
        detailMode={() => "normal"}
        onToggleExpand={() => {}}
        onCopyText={() => {}}
        onOpenFile={() => {}}
      />
    </View>
  </Window>
));
