import { describe, expect, test } from "vitest";

import { undoMessage } from "./chat-changes.ts";
import { chatToolGroupSummary, splitLiveRun } from "./chat-groups.ts";
import type { ChatEntry, ChatTool } from "./chat-view-types.ts";

const tool = (id: string, fields: Partial<ChatTool> & Pick<ChatTool, "kind">): ChatTool => ({
  id,
  label: id,
  status: fields.kind === "thinking" ? undefined : "done",
  ...fields,
});

describe("chatToolGroupSummary", () => {
  test("counts finished calls by kind in a fixed order, past tense, without thinking", () => {
    expect(
      chatToolGroupSummary([
        tool("s", { kind: "search" }),
        tool("c1", { kind: "command" }),
        tool("t", { kind: "thinking" }),
        tool("f", { kind: "file" }),
        tool("c2", { kind: "command" }),
        tool("e", { kind: "edit" }),
        tool("o", { kind: "other" }),
      ]),
    ).toEqual({
      label: "Ran 2 commands, read 1 file, edited 1 file, searched for 1 pattern, used 1 tool",
      current: undefined,
      currentIsCommand: false,
    });
  });

  test("while live, counts only finished calls and names the running one with its subject", () => {
    const summary = chatToolGroupSummary([
      tool("c1", { kind: "command" }),
      tool("python3 - <<'PY'", { kind: "command", status: "running" }),
    ]);
    expect(summary).toMatchObject({
      label: "Ran 1 command",
      current: "python3 - <<'PY'",
      currentIsCommand: true,
    });
    expect(
      chatToolGroupSummary([
        tool("Read", { kind: "file", status: "running", summary: "apps/web/a.ts" }),
        tool("Search", { kind: "search", status: "running", summary: '"x"' }),
      ]),
    ).toMatchObject({ label: "Running 2 tools", current: "Read apps/web/a.ts" });
  });

  test("ends in what failed or was stopped, and does not count stopped calls as run (decision 0150)", () => {
    expect(
      chatToolGroupSummary([
        tool("a", { kind: "command", status: "failed" }),
        tool("b", { kind: "command", status: "interrupted" }),
        tool("c", { kind: "command" }),
      ]),
    ).toMatchObject({ label: "Ran 2 commands", outcome: "(1 failed, 1 stopped)" });
    expect(
      chatToolGroupSummary([
        tool("a", { kind: "command", status: "interrupted" }),
        tool("b", { kind: "file", status: "interrupted" }),
      ]),
    ).toMatchObject({ label: "2 tool calls", outcome: "(2 stopped)" });
    expect(chatToolGroupSummary([tool("a", { kind: "command" })])).not.toHaveProperty("outcome");
  });

  test("reads a run of thinking alone as thoughts", () => {
    expect(
      chatToolGroupSummary([tool("a", { kind: "thinking" }), tool("b", { kind: "thinking" })])
        .label,
    ).toBe("Thought 2 times");
  });
});

describe("splitLiveRun", () => {
  const text = (id: string): ChatEntry => ({ kind: "markdown", id, text: id });
  const run = (id: string): ChatEntry => ({ kind: "tools", id, tools: [] });

  test("takes the calls after the agent last wrote, and leaves earlier runs in place", () => {
    const entries = [text("u"), run("r1"), text("a1"), run("r2"), run("r3")];
    expect(splitLiveRun(entries)).toEqual({
      stream: [text("u"), run("r1"), text("a1")],
      run: [run("r2"), run("r3")],
    });
  });

  test("has no run when the agent wrote last", () => {
    const entries = [run("r1"), text("a1")];
    expect(splitLiveRun(entries)).toEqual({ stream: entries, run: [] });
  });
});

describe("undoMessage", () => {
  test("asks the agent to restore the turn's files, one per line", () => {
    expect(
      undoMessage([
        { path: "src/a.ts", added: 1, removed: 0 },
        { path: "src/b.ts", added: 0, removed: 2 },
      ]),
    ).toBe(
      "Undo the changes you made to these 2 files in your last turn and restore them to their previous state:\n- src/a.ts\n- src/b.ts",
    );
    expect(undoMessage([{ path: "a.ts", added: 1, removed: 0 }])).toMatch(
      /^Undo the changes you made to this file/,
    );
  });
});
