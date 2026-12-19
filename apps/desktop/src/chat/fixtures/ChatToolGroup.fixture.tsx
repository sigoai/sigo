import { mount, Storage, View } from "nsh";
import { Window } from "nsh/desktop";

import { ChatToolGroup } from "../ChatToolRow.tsx";
import type { ChatRowVm, ChatToolCallRowVm } from "../types.ts";

export const FIXTURE_BOARD = "ChatToolGroup";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 640, height: 360 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { state: "done", expanded: "false" },
  { state: "done", expanded: "true" },
  { state: "running", expanded: "false" },
  { state: "running", expanded: "true" },
  { state: "failed", expanded: "false" },
  { state: "failed", expanded: "true" },
] as const;

interface FixtureState {
  readonly state: "done" | "running" | "failed";
  readonly expanded: boolean;
}

async function readState(): Promise<FixtureState> {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    if (!raw) return { state: "done", expanded: false };
    const parsed = JSON.parse(raw) as { state?: string; expanded?: string | boolean };
    const st = parsed.state === "running" || parsed.state === "failed" ? parsed.state : "done";
    const exp = parsed.expanded === true || parsed.expanded === "true";
    return { state: st, expanded: exp };
  } catch {
    // Fall back to default state when fixture storage is absent.
    return { state: "done", expanded: false };
  }
}

const current = await readState();

const tools: ChatToolCallRowVm[] = [
  {
    id: "t1",
    toolUseId: "u1",
    toolKind: "command",
    name: "Bash",
    title: "Ran ls -la docs/design/",
    what: "ls -la docs/design/",
    text: "ls -la docs/design/",
    output: '1370: "title": "Leads · user menu"',
    file: null,
    diffPatch: null,
    diffAdded: 0,
    diffRemoved: 0,
    status: "done",
    exitCode: 0,
    lineCount: 1,
    durationMs: 120,
  },
  {
    id: "t2",
    toolUseId: "u2",
    toolKind: "file",
    name: "Read",
    title: "Read docs/design/admin-sync.dc.html",
    what: "docs/design/admin-sync.dc.html · 412 lines",
    text: "",
    output: "",
    file: "docs/design/admin-sync.dc.html",
    diffPatch: null,
    diffAdded: 0,
    diffRemoved: 0,
    status: "done",
    exitCode: null,
    lineCount: 412,
    durationMs: 25,
  },
  {
    id: "t3",
    toolUseId: "u3",
    toolKind: "command",
    name: "Bash",
    title: "Ran python3",
    what: "python3 - <<'PY'",
    text: "python3 - <<'PY'",
    output: current.state === "failed" ? "KeyError: data-grid" : "<main><header><nav>...",
    file: null,
    diffPatch: null,
    diffAdded: 0,
    diffRemoved: 0,
    status:
      current.state === "running" ? "running" : current.state === "failed" ? "failed" : "done",
    exitCode: current.state === "failed" ? 1 : 0,
    lineCount: 1,
    durationMs: 400,
  },
];

const row: ChatRowVm = {
  id: "group-fixture",
  kind: "tool_group",
  role: "tool",
  title:
    current.state === "running" ? "Ran 2 commands, read 1 file" : "Ran 3 commands, read 1 file",
  what: current.state === "running" ? "python3 - <<'PY'" : "",
  text: "",
  output: "",
  file: null,
  diffPatch: null,
  diffAdded: 0,
  diffRemoved: 0,
  toolKind: null,
  status: current.state,
  streaming: current.state === "running",
  exitCode: null,
  durationMs: null,
  failedCount: current.state === "failed" ? 1 : 0,
  groupedTools: tools,
  planTasks: [],
};

const expandedIds = new Set<string>(current.expanded ? [row.id] : []);

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} title="ChatToolGroup" defaultSize={FIXTURE_SIZE}>
    <View class="flex-1 bg-surface-card px-5 py-4">
      <ChatToolGroup
        row={() => row}
        expandedIds={() => expandedIds}
        detailMode={() => "normal"}
        onToggleExpand={() => {}}
      />
    </View>
  </Window>
));
