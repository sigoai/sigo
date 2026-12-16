import { describe, expect, test } from "vitest";

import type { ConversationEntry } from "../contract.ts";
import { toChatEntries } from "./chat-entries.ts";
import type { ChatEntry, ChatTool } from "./chat-view-types.ts";

type Call = Extract<ConversationEntry, { kind: "tool_call" }>;
type Result = Extract<ConversationEntry, { kind: "tool_result" }>;

const call = (id: string, fields: Partial<Call> & Pick<Call, "tool" | "name" | "text">): Call => ({
  id,
  kind: "tool_call",
  toolUseId: `t-${id}`,
  ...fields,
});
const result = (id: string, fields: Partial<Result> = {}): Result => ({
  id: `r-${id}`,
  kind: "tool_result",
  toolUseId: `t-${id}`,
  status: "done",
  text: "",
  lineCount: 0,
  ...fields,
});

function rows(entries: readonly ConversationEntry[]): ChatTool[] {
  const tools = (entry: ChatEntry): ChatTool[] => (entry.kind === "tools" ? [...entry.tools] : []);
  return toChatEntries(entries).flatMap(tools);
}
const lineTexts = (tool: ChatTool | undefined) =>
  tool?.block?.lines.map((line) => line.parts.map((part) => part.text).join("")) ?? [];

describe("toChatEntries tool calls", () => {
  test("puts consecutive thinking and tool calls in one block, split by messages", () => {
    const entries: ConversationEntry[] = [
      { id: "k1", kind: "thinking", text: "First idea.\n\nSecond idea." },
      call("c1", { tool: "command", name: "Bash", text: "ls" }),
      result("c1", { text: "a.ts", lineCount: 1 }),
      { id: "a1", kind: "assistant", text: "Done." },
      call("c2", { tool: "command", name: "Bash", text: "pwd" }),
    ];
    const detailed = toChatEntries(entries, { live: true, view: "detailed" });
    expect(detailed.map((entry) => [entry.kind, entry.id])).toEqual([
      ["tools", "k1"],
      ["markdown", "a1"],
      ["tools", "c2"],
    ]);
    expect(detailed[0]?.kind === "tools" && detailed[0].tools[0]).toEqual({
      id: "k1",
      kind: "thinking",
      label: "Thinking",
      thoughts: ["First idea.", "Second idea."],
      defaultExpanded: true,
    });
    // Normal leaves the thinking out, so the block starts at the call (decision 0150).
    expect(rows(entries).map((row) => row.id)).toEqual(["c1", "c2"]);
  });

  test("a call without a result runs until the user speaks again, then reads as interrupted", () => {
    const pending = call("c1", { tool: "command", name: "Bash", text: "sleep 9" });
    // The verb says it runs (decision 0151), so the row has no summary yet.
    expect(rows([pending])[0]).toMatchObject({
      status: "running",
      label: "Running",
      command: "sleep 9",
    });
    expect(rows([pending])[0]?.summary).toBeUndefined();
    expect(lineTexts(rows([pending])[0])).toEqual(["$ sleep 9", "No output yet"]);
    const later = rows([pending, { id: "u1", kind: "user", text: "stop" }])[0];
    expect(later).toMatchObject({ status: "interrupted", label: "Ran", summary: "Interrupted" });
    expect(lineTexts(later)).toEqual(["$ sleep 9", "Stopped before it finished"]);
  });

  test("words a call in the -ing form while it runs and in the past tense once it settles", () => {
    const calls = [
      call("f", { tool: "file", name: "Read", text: "a.ts" }),
      call("e", { tool: "edit", name: "Edit", text: "a.ts" }),
      call("w", { tool: "edit", name: "Write", text: "b.ts", creates: true }),
      call("s", { tool: "search", name: "Grep", text: "x" }),
    ];
    expect(rows(calls).map((row) => row.label)).toEqual([
      "Reading",
      "Editing",
      "Writing",
      "Searching",
    ]);
    const settled = rows([...calls, { id: "u1", kind: "user", text: "stop" }]);
    expect(settled.map((row) => row.label)).toEqual(["Read", "Edited", "Wrote", "Searched"]);
  });

  test("says how long the agent thought, up to the record after it, as the Claude app does", () => {
    const thought = (at: string): ConversationEntry => ({
      id: "k1",
      kind: "thinking",
      text: "Idea.",
      at,
    });
    const label = (at: string, next: string | undefined) => {
      const [entry] = toChatEntries(
        [thought(at), { id: "a1", kind: "assistant", text: "Done.", ...(next && { at: next }) }],
        { view: "detailed" },
      );
      return entry?.kind === "tools" ? entry.tools[0]?.label : undefined;
    };
    expect(label("2026-12-09T03:00:00.000Z", "2026-12-09T03:00:12.400Z")).toBe("Thought for 12s");
    expect(label("2026-12-09T03:00:00.000Z", "2026-12-09T03:01:05.000Z")).toBe("Thought for 1m 5s");
    expect(label("2026-12-09T03:00:00.000Z", "2026-12-09T04:05:00.000Z")).toBe("Thought for 1h 5m");
    // Without the next record's time the length is unknown.
    expect(label("2026-12-09T03:00:00.000Z", undefined)).toBe("Thinking");
  });

  test("drops a result whose call fell outside the loaded entries", () => {
    expect(toChatEntries([result("gone", { text: "x", lineCount: 1 })])).toEqual([]);
  });
});

describe("toChatEntries command rows", () => {
  test("summarises a finished command by its last line, with exit code and time in the footer", () => {
    const [row] = rows([
      call("c1", {
        tool: "command",
        name: "Bash",
        text: "pnpm check",
        at: "2026-12-09T03:00:00.000Z",
      }),
      result("c1", {
        text: "lint ok\nTests 412 passed\n",
        lineCount: 2,
        at: "2026-12-09T03:00:21.000Z",
      }),
    ]);
    expect(row).toMatchObject({
      kind: "command",
      label: "Ran",
      command: "pnpm check",
      status: "done",
      summary: "Tests 412 passed",
      block: { label: "Command output", lead: "Exit 0", rest: " · 21 s", total: 3 },
    });
    expect(lineTexts(row)).toEqual(["$ pnpm check", "lint ok", "Tests 412 passed", ""]);
  });

  test("leads a failed command with its exit code and says how much output Chat did not keep", () => {
    const [row] = rows([
      call("c1", { tool: "command", name: "Bash", text: "pnpm test" }),
      result("c1", {
        status: "failed",
        exitCode: 1,
        text: "FAIL a\n3 tests failed",
        lineCount: 64,
      }),
    ]);
    // Only the outcome is set apart, for clients to draw in danger (decision 0151).
    expect(row).toMatchObject({
      status: "failed",
      label: "Ran",
      command: "pnpm test",
      outcome: "Exit 1",
      summary: "3 tests failed",
    });
    expect(row?.block).toMatchObject({ lead: "Exit 1", total: 65 });
    expect(lineTexts(row).at(-1)).toBe("… 62 more lines in the terminal");
  });
});

describe("toChatEntries file, edit, search and other rows", () => {
  test("numbers a file excerpt from where it starts and says where it sits in the file", () => {
    const [row] = rows([
      call("c1", { tool: "file", name: "Read", text: "apps/web/a.ts" }),
      result("c1", { text: "import x;\n", lineCount: 2, firstLine: 12, totalLines: 212 }),
    ]);
    expect(row).toMatchObject({
      label: "Read",
      summary: "apps/web/a.ts · 212 lines",
      block: { label: "File excerpt", path: "apps/web/a.ts", rest: "Lines 12–13 of 212" },
    });
    expect(row?.block?.lines.map((line) => line.num)).toEqual(["12", "13"]);
  });

  test("opens a read file at its excerpt, and an edit at its first hunk in the diff view", () => {
    const [read, edited] = rows([
      call("c1", { tool: "file", name: "Read", text: "a.ts", file: "/w/a.ts" }),
      result("c1", { text: "x\n", lineCount: 1, firstLine: 12, totalLines: 40 }),
      call("c2", { tool: "edit", name: "Edit", text: "b.ts", file: "/w/b.ts" }),
      result("c2", { hunks: [{ oldStart: 3, newStart: 5, lines: ["-a", "+b"] }] }),
    ]);
    expect(read?.block?.open).toEqual({ file: "/w/a.ts", line: 12 });
    expect(edited?.block?.open).toEqual({ file: "/w/b.ts", line: 5, diff: true });
  });

  test("leaves out a subject the call does not name instead of leading with a separator", () => {
    const [row] = rows([
      call("c1", { tool: "file", name: "Read", text: "" }),
      result("c1", { text: "x", lineCount: 1 }),
    ]);
    expect(row?.summary).toBe("1 line");
  });

  test("ends a failed read with the reason, in the row and in the footer", () => {
    const [row] = rows([
      call("c1", { tool: "file", name: "Read", text: "a.ts" }),
      result("c1", { status: "failed", text: "File does not exist.", lineCount: 1 }),
    ]);
    expect(row).toMatchObject({
      label: "Read",
      summary: "a.ts",
      outcome: "File does not exist.",
      block: { lead: "Failed", rest: " · File does not exist." },
    });
  });

  test("draws an edit as a numbered diff and counts the whole change on the row", () => {
    const [row] = rows([
      call("c1", { tool: "edit", name: "Edit", text: "a.ts" }),
      result("c1", {
        hunks: [{ oldStart: 14, newStart: 14, lines: ["-old", "+new", " same", "+more"] }],
        added: 2,
        removed: 1,
      }),
    ]);
    expect(row).toMatchObject({
      label: "Edited",
      summary: "a.ts",
      counts: { added: 2, removed: 1 },
      block: { label: "Changes", rest: "1 hunk" },
    });
    expect(
      row?.block?.lines.map((line) => [
        line.num,
        line.sign,
        line.parts.map((p) => p.text).join(""),
      ]),
    ).toEqual([
      ["", " ", "@@ -14,2 +14,3 @@"],
      ["14", "-", "old"],
      ["14", "+", "new"],
      ["15", " ", "same"],
      ["16", "+", "more"],
    ]);
  });

  test("groups search matches by file and underlines each match", () => {
    const [row] = rows([
      call("c1", { tool: "search", name: "Grep", text: "ChatTool", scope: "apps/web" }),
      result("c1", {
        text: "ui/a.tsx:14:export interface ChatTool {\nui/a.tsx:31:  tools: ChatTool[]\nui/b.tsx:8:const t: ChatTool",
        lineCount: 3,
      }),
    ]);
    expect(row).toMatchObject({
      summary: '"ChatTool" in apps/web · 3 matches in 2 files',
      block: { rest: "3 matches in 2 files", showAllLabel: "Show all" },
    });
    expect(lineTexts(row)[0]).toBe("ui/a.tsx · 2");
    expect(row?.block?.lines[1]).toEqual({
      num: "14",
      parts: [{ text: "export interface " }, { text: "ChatTool", tone: "match" }, { text: " {" }],
    });
  });

  test("names an MCP tool by its own part and lists its input and output", () => {
    const [row] = rows([
      call("c1", {
        tool: "other",
        name: "mcp__docs__fetch",
        text: "https://example.com/a",
        input: [{ key: "url", value: "https://example.com/a" }],
      }),
      result("c1", { text: "Hooks receive session_id.", lineCount: 1 }),
    ]);
    expect(row).toMatchObject({ kind: "other", label: "fetch", summary: "https://example.com/a" });
    expect(lineTexts(row)).toEqual([
      "Input",
      'url: "https://example.com/a"',
      "Output",
      "Hooks receive session_id.",
    ]);
  });
});
