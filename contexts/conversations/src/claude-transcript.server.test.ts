import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseClaudeLine, parseClaudeTranscript } from "./server/claude-transcript.ts";

const fixture = readFileSync(
  new URL("../test/fixtures/claude-basic.jsonl", import.meta.url),
  "utf8",
);

describe("Claude transcript adapter", () => {
  it("keeps messages, thinking, tool calls and results in transcript order, without meta or sidechain", () => {
    const { entries } = parseClaudeTranscript(fixture);
    expect(entries).toEqual([
      {
        id: "u1",
        kind: "user",
        text: "Add a retry to the fetch helper",
        at: "2026-12-09T03:00:00.000Z",
      },
      { id: "a-think", kind: "thinking", text: "plan", at: "2026-12-09T03:00:02.000Z" },
      {
        id: "a-text",
        kind: "assistant",
        text: "I will add a retry with backoff.",
        at: "2026-12-09T03:00:03.000Z",
      },
      { id: "a-tool", kind: "tool_call", toolUseId: "t1", tool: "edit", name: "Edit", text: "" },
      {
        id: "u-result",
        kind: "tool_result",
        toolUseId: "t1",
        status: "done",
        text: "ok",
        lineCount: 1,
      },
      { id: "u2", kind: "user", text: "Thanks\n\nalso run tests", at: "2026-12-09T03:01:00.000Z" },
    ]);
  });

  it("counts unknown and malformed records instead of failing", () => {
    const { dropped } = parseClaudeTranscript(fixture);
    expect(dropped).toEqual({ unknown: 1, malformed: 1 });
  });

  it("handles a scrubbed real transcript: visible entries only, nothing unknown", () => {
    const real = readFileSync(
      new URL("../test/fixtures/claude-real-shape.jsonl", import.meta.url),
      "utf8",
    );
    const { entries, dropped } = parseClaudeTranscript(real);
    // Expected counts taken independently from the fixture with a separate script.
    const count = (kind: string) => entries.filter((entry) => entry.kind === kind).length;
    expect(entries).toHaveLength(82);
    expect([count("user"), count("assistant"), count("thinking")]).toEqual([2, 4, 20]);
    expect([count("tool_call"), count("tool_result")]).toEqual([28, 28]);
    const tools = entries.flatMap((entry) => (entry.kind === "tool_call" ? [entry.tool] : []));
    expect(tools.filter((tool) => tool === "command")).toHaveLength(20); // Bash
    expect(tools.filter((tool) => tool === "file")).toHaveLength(3); // Read
    expect(tools.filter((tool) => tool === "edit")).toHaveLength(2); // Write
    expect(tools.filter((tool) => tool === "other")).toHaveLength(3); // Skill, Agent
    const calls = new Set(entries.flatMap((e) => (e.kind === "tool_call" ? [e.toolUseId] : [])));
    const results = entries.flatMap((e) => (e.kind === "tool_result" ? [e.toolUseId] : []));
    expect(results.filter((id) => !calls.has(id))).toEqual([]);
    expect(new Set(entries.map(({ id }) => id)).size).toBe(entries.length);
    expect(dropped).toEqual({ unknown: 0, malformed: 0 });
  });
});

describe("parseClaudeLine compaction summary", () => {
  it("surfaces the auto-compaction summary as its own kind, not a user message", () => {
    const line = JSON.stringify({
      type: "user",
      uuid: "u-summary",
      isSidechain: false,
      isCompactSummary: true,
      message: {
        role: "user",
        content: "This session is being continued from a previous conversation",
      },
    });
    expect(parseClaudeLine(line)).toEqual({
      kind: "entries",
      entries: [
        {
          id: "u-summary",
          kind: "compaction",
          text: "This session is being continued from a previous conversation",
        },
      ],
    });
  });
});

describe("parseClaudeLine notices and mid-turn messages", () => {
  const notification = (status: string) =>
    [
      "<task-notification>",
      "<task-id>b1</task-id>",
      `<status>${status}</status>`,
      '<summary>Background command "Run the suite" completed (exit code 0)</summary>',
      "</task-notification>",
    ].join("\n");
  const queued = (prompt: unknown, origin: string) =>
    JSON.stringify({
      type: "attachment",
      uuid: "q1",
      isSidechain: false,
      timestamp: "2026-12-10T09:00:00.000Z",
      attachment: {
        type: "queued_command",
        prompt,
        origin: { kind: origin },
        commandMode: "prompt",
      },
    });

  it("reads a task notification Claude writes as a user record as a notice with its summary", () => {
    const line = JSON.stringify({
      type: "user",
      uuid: "n1",
      origin: { kind: "task-notification" },
      message: { role: "user", content: notification("completed") },
    });
    expect(parseClaudeLine(line)).toEqual({
      kind: "entries",
      entries: [
        {
          id: "n1",
          kind: "notice",
          text: 'Background command "Run the suite" completed (exit code 0)',
          tone: "done",
        },
      ],
    });
  });

  it("shows a message sent while the agent worked as the user's, and a notification then as part of the turn", () => {
    expect(parseClaudeLine(queued("also check the logs", "human"))).toEqual({
      kind: "entries",
      entries: [
        { id: "q1", kind: "user", text: "also check the logs", at: "2026-12-10T09:00:00.000Z" },
      ],
    });
    expect(parseClaudeLine(queued(notification("failed"), "task-notification"))).toMatchObject({
      entries: [{ id: "q1", kind: "notice", tone: "failed", midTurn: true }],
    });
    expect(parseClaudeLine(queued(notification("killed"), "task-notification"))).toMatchObject({
      entries: [{ tone: "stopped" }],
    });
  });

  it("reads slash and ! commands as typed, their output on its own, and an interruption as a notice", () => {
    const user = (content: string) =>
      parseClaudeLine(
        JSON.stringify({ type: "user", uuid: "u1", message: { role: "user", content } }),
      );
    expect(
      user(
        "<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>opus</command-args>",
      ),
    ).toEqual({ kind: "entries", entries: [{ id: "u1", kind: "command", text: "/model opus" }] });
    expect(
      user("<command-message>compact</command-message>\n<command-name>/compact</command-name>"),
    ).toMatchObject({
      entries: [{ kind: "command", text: "/compact" }],
    });
    expect(user("<local-command-stdout>Set model to Opus</local-command-stdout>")).toMatchObject({
      entries: [{ kind: "command_output", text: "Set model to Opus" }],
    });
    expect(user("<bash-input>git status</bash-input>")).toMatchObject({
      entries: [{ kind: "command", text: "!git status" }],
    });
    expect(
      user("<bash-stdout></bash-stdout><bash-stderr>fatal: not a repo</bash-stderr>"),
    ).toMatchObject({
      entries: [{ kind: "command_output", text: "fatal: not a repo" }],
    });
    expect(user("[Request interrupted by user for tool use]")).toMatchObject({
      entries: [{ kind: "notice", text: "Interrupted", tone: "stopped" }],
    });
    // Prose that only mentions a tag stays the user's message.
    expect(user("Why does <command-name> show up raw?")).toMatchObject({
      entries: [{ kind: "user" }],
    });
  });

  it("ignores other attachments and messages from other agents", () => {
    expect(parseClaudeLine(queued("<peer-message>hi</peer-message>", "peer"))).toEqual({
      kind: "ignored",
    });
    const hook = JSON.stringify({
      type: "attachment",
      uuid: "h1",
      attachment: { type: "hook_success", content: "ok" },
    });
    expect(parseClaudeLine(hook)).toEqual({ kind: "ignored" });
  });
});

const call = (name: string, input: Record<string, unknown>) =>
  JSON.stringify({
    type: "assistant",
    uuid: "a1",
    timestamp: "2026-12-09T03:00:00.000Z",
    message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name, input }] },
  });
const result = (content: unknown, extra: Record<string, unknown> = {}, isError = false) =>
  JSON.stringify({
    type: "user",
    uuid: "u1",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "t1", content, is_error: isError }],
    },
    ...extra,
  });
const only = (line: string) => {
  const parsed = parseClaudeLine(line);
  if (parsed.kind !== "entries" || parsed.entries.length !== 1)
    throw new Error("expected one entry");
  return parsed.entries[0];
};

describe("parseClaudeLine usage", () => {
  it("tags each entry of a model message with its id and output tokens, and leaves user records alone", () => {
    const assistant = (uuid: string, block: Record<string, unknown>) =>
      JSON.stringify({
        type: "assistant",
        uuid,
        message: {
          id: "msg_1",
          role: "assistant",
          content: [block],
          usage: { output_tokens: 691 },
        },
      });
    const usage = { message: "msg_1", output: 691 };
    // Claude writes one record per block, each repeating the message's usage.
    expect(parseClaudeLine(assistant("a1", { type: "text", text: "Checking." }))).toEqual({
      kind: "entries",
      entries: [{ id: "a1", kind: "assistant", text: "Checking.", usage }],
    });
    const call = parseClaudeLine(
      assistant("a2", { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }),
    );
    expect(call.kind === "entries" && call.entries[0]?.usage).toEqual(usage);
    const user = parseClaudeLine(
      JSON.stringify({ type: "user", uuid: "u1", message: { role: "user", content: "hi" } }),
    );
    expect(user).toEqual({ kind: "entries", entries: [{ id: "u1", kind: "user", text: "hi" }] });
  });
});

describe("parseClaudeLine tool calls", () => {
  it("names what each kind of tool acts on", () => {
    expect(only(call("Bash", { command: "pnpm check", description: "Run checks" }))).toEqual({
      id: "a1",
      kind: "tool_call",
      toolUseId: "t1",
      tool: "command",
      name: "Bash",
      text: "pnpm check",
      at: "2026-12-09T03:00:00.000Z",
    });
    expect(only(call("Read", { file_path: "/w/a.ts", limit: 20 }))).toMatchObject({
      tool: "file",
      text: "/w/a.ts",
    });
    expect(only(call("Grep", { pattern: "ChatTool", path: "apps/web" }))).toMatchObject({
      tool: "search",
      text: "ChatTool",
      scope: "apps/web",
    });
  });

  it("shows paths inside the project relative to it, and others as they are", () => {
    const inProject = (name: string, input: Record<string, unknown>) =>
      only(call(name, input).replace('"type":"assistant"', '"type":"assistant","cwd":"/w/repo"'));
    // The absolute path stays alongside, so Chat can open the file.
    expect(inProject("Edit", { file_path: "/w/repo/apps/a.ts" })).toMatchObject({
      text: "apps/a.ts",
      file: "/w/repo/apps/a.ts",
    });
    expect(inProject("Read", { file_path: "notes.md" })).not.toHaveProperty("file");
    expect(inProject("Read", { file_path: "/etc/hosts" })).toMatchObject({ text: "/etc/hosts" });
    expect(inProject("Grep", { pattern: "x", path: "/w/repo/apps" })).toMatchObject({
      scope: "apps",
    });
    // A command is shown exactly as the agent ran it.
    expect(inProject("Bash", { command: "cat /w/repo/a.ts" })).toMatchObject({
      text: "cat /w/repo/a.ts",
    });
  });

  it("keeps an unknown tool, with its input as key/value lines", () => {
    expect(
      only(call("mcp__docs__fetch", { url: "https://example.com/a", depth: 2, deep: { a: 1 } })),
    ).toMatchObject({
      tool: "other",
      name: "mcp__docs__fetch",
      text: "https://example.com/a",
      input: [
        { key: "url", value: "https://example.com/a" },
        { key: "depth", value: "2" },
        { key: "deep", value: '{"a":1}' },
      ],
    });
  });

  it("gives every block of a multi-block record its own stable id", () => {
    const line = JSON.stringify({
      type: "assistant",
      uuid: "a1",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "Checking." },
          { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
        ],
      },
    });
    const parsed = parseClaudeLine(line);
    expect(parsed.kind === "entries" && parsed.entries.map(({ id, kind }) => [id, kind])).toEqual([
      ["a1", "assistant"],
      ["a1:1", "tool_call"],
    ]);
  });
});

describe("parseClaudeLine tool results", () => {
  it("reads the exit code off a failed command", () => {
    expect(only(result("Exit code 1\nFAIL a.test.ts\nTests 1 failed", {}, true))).toEqual({
      id: "u1",
      kind: "tool_result",
      toolUseId: "t1",
      status: "failed",
      text: "FAIL a.test.ts\nTests 1 failed",
      lineCount: 2,
      exitCode: 1,
    });
  });

  it("marks interrupted and declined calls as interrupted, not failed", () => {
    const interrupted = { toolUseResult: { stdout: "", stderr: "", interrupted: true } };
    expect(only(result("partial", interrupted))).toMatchObject({ status: "interrupted" });
    expect(
      only(
        result(
          "The user doesn't want to proceed with this tool use. The tool use was rejected",
          {},
          true,
        ),
      ),
    ).toMatchObject({ status: "interrupted" });
    expect(only(result("[Request interrupted by user for tool use]", {}, true))).toMatchObject({
      status: "interrupted",
    });
  });

  it("strips the error tag from a tool error", () => {
    expect(
      only(
        result("<tool_use_error>String to replace not found in file.</tool_use_error>", {}, true),
      ),
    ).toMatchObject({ status: "failed", text: "String to replace not found in file." });
  });

  it("keeps a file excerpt with where it starts and how long the file is", () => {
    const toolUseResult = {
      type: "text",
      file: { filePath: "/w/a.ts", content: "a\nb\n", numLines: 2, startLine: 12, totalLines: 212 },
    };
    expect(only(result("12\ta\n13\tb", { toolUseResult }))).toMatchObject({
      status: "done",
      text: "a\nb",
      lineCount: 2,
      firstLine: 12,
      totalLines: 212,
    });
  });

  it("keeps an edit's hunks and counts the whole change", () => {
    const toolUseResult = {
      filePath: "/w/a.ts",
      structuredPatch: [
        { oldStart: 14, oldLines: 2, newStart: 14, newLines: 3, lines: [" a", "-b", "+c", "+d"] },
      ],
    };
    expect(only(result("The file /w/a.ts has been updated.", { toolUseResult }))).toMatchObject({
      text: "",
      hunks: [{ oldStart: 14, newStart: 14, lines: [" a", "-b", "+c", "+d"] }],
      added: 2,
      removed: 1,
    });
  });

  it("shows a newly written file as one hunk of added lines", () => {
    const toolUseResult = {
      type: "create",
      filePath: "/w/new.ts",
      content: "x\ny\n",
      structuredPatch: [],
    };
    expect(only(result("File created successfully", { toolUseResult }))).toMatchObject({
      hunks: [{ oldStart: 0, newStart: 1, lines: ["+x", "+y"] }],
      added: 2,
      removed: 0,
    });
  });

  it("cuts long output to the lines Chat keeps but reports how many there were", () => {
    const long = Array.from({ length: 250 }, (_, index) => `line ${index + 1}`).join("\n");
    const entry = only(result(long));
    expect(entry).toMatchObject({ lineCount: 250 });
    expect(entry.text.split("\n")).toHaveLength(200);
    expect(entry.text.endsWith("line 200")).toBe(true);
  });
});
