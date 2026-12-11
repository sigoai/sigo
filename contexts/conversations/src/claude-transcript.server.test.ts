import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { parseClaudeLine, parseClaudeTranscript } from "./server/claude-transcript.ts";
import { startTranscriptTail } from "./server/transcript-tail.ts";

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
    expect(tools.filter((tool) => tool === "agent")).toHaveLength(1); // Agent
    expect(tools.filter((tool) => tool === "other")).toHaveLength(2); // Skill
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
      entries: [{ kind: "notice", text: "Stopped", tone: "stopped" }],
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
      description: "Run checks",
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

describe("parseClaudeLine subagents", () => {
  // Shapes taken from Claude Code 2.1.340 transcripts (decision 0089).
  it("reads an Agent call as an agent tool with its type and task", () => {
    const input = {
      description: "Check ChatThread",
      subagent_type: "Explore",
      prompt: "Long brief",
    };
    expect(only(call("Agent", input))).toEqual({
      id: "a1",
      kind: "tool_call",
      toolUseId: "t1",
      tool: "agent",
      name: "Agent",
      agentType: "Explore",
      text: "Check ChatThread",
      at: "2026-12-09T03:00:00.000Z",
    });
    // Older Claude Code calls the tool Task.
    expect(only(call("Task", { description: "Map records" }))).toMatchObject({
      tool: "agent",
      text: "Map records",
    });
  });

  it("keeps a finished subagent's report, tool count and time, and marks one sent to the background", () => {
    const completed = {
      status: "completed",
      agentId: "a9",
      agentType: "Explore",
      content: [{ type: "text", text: "Board and code match." }],
      totalDurationMs: 72_000,
      totalToolUseCount: 6,
    };
    const wrapped = [
      { type: "text", text: "[Subagent hand-back] The text below is the final report" },
    ];
    expect(only(result(wrapped, { toolUseResult: completed }))).toEqual({
      id: "u1",
      kind: "tool_result",
      toolUseId: "t1",
      status: "done",
      text: "Board and code match.",
      lineCount: 1,
      toolCount: 6,
      durationMs: 72_000,
    });
    const launched = { isAsync: true, status: "async_launched", agentId: "a9", description: "x" };
    const text = [{ type: "text", text: "Async agent launched successfully." }];
    expect(only(result(text, { toolUseResult: launched }))).toEqual({
      id: "u1",
      kind: "tool_result",
      toolUseId: "t1",
      status: "done",
      text: "",
      lineCount: 0,
      background: true,
      taskId: "a9",
    });
  });

  it("marks a background command or monitor as started, with its task id, not as finished (decision 0121)", () => {
    const started = [{ type: "text", text: "Command running in background with ID: bq1." }];
    expect(
      only(result(started, { toolUseResult: { stdout: "", backgroundTaskId: "bq1" } })),
    ).toMatchObject({ status: "done", text: "", background: true, taskId: "bq1" });
    expect(
      only(result(started, { toolUseResult: { taskId: "bm1", timeoutMs: 300000 } })),
    ).toMatchObject({ background: true, taskId: "bm1" });
    // A task tool's result names a task too, but starts nothing.
    expect(
      only(result(started, { toolUseResult: { taskId: "3", success: true } })),
    ).not.toHaveProperty("background");
  });

  it("reads a monitor's event as a notice that keeps the event and finishes no call", () => {
    const line = JSON.stringify({
      type: "user",
      uuid: "n1",
      message: {
        role: "user",
        content: [
          "<task-notification>",
          "<task-id>bm1</task-id>",
          "<tool-use-id>t-m1</tool-use-id>",
          '<summary>Monitor event: "CI results"</summary>',
          "<event>Boss CI/CD: failure</event>",
          "</task-notification>",
        ].join("\n"),
      },
    });
    const parsed = parseClaudeLine(line);
    const notice = parsed.kind === "entries" ? parsed.entries[0] : undefined;
    expect(notice).toMatchObject({ kind: "notice", result: "Boss CI/CD: failure" });
    expect(notice).not.toHaveProperty("toolUseId");
  });

  it("reads a background subagent's finish with the call it answers, its result and usage", () => {
    const content = [
      "<task-notification>",
      "<task-id>a9</task-id>",
      "<tool-use-id>t1</tool-use-id>",
      "<status>completed</status>",
      '<summary>Agent "Check ChatThread" finished</summary>',
      "<result>Board and code match.</result>",
      "<usage><subagent_tokens>123314</subagent_tokens><tool_uses>9</tool_uses><duration_ms>96833</duration_ms></usage>",
      "</task-notification>",
    ].join("\n");
    const line = JSON.stringify({ type: "user", uuid: "n1", message: { role: "user", content } });
    expect(only(line)).toEqual({
      id: "n1",
      kind: "notice",
      text: 'Agent "Check ChatThread" finished',
      tone: "done",
      toolUseId: "t1",
      result: "Board and code match.",
      toolCount: 9,
      durationMs: 96_833,
    });
  });

  it("reads a subagent's own records as compact tool entries tagged with the call that started it", () => {
    const sidechain = (line: string) =>
      line
        .replace('"type":', '"isSidechain":true,"type":')
        .replace("}}]", '}}],"usage":{"output_tokens":5}');
    const text = JSON.stringify({
      type: "assistant",
      uuid: "s0",
      isSidechain: true,
      message: { role: "assistant", content: [{ type: "text", text: "Looking." }] },
    });
    expect(parseClaudeLine(text, { parent: "p1" })).toEqual({ kind: "ignored" });
    expect(
      parseClaudeLine(sidechain(call("Bash", { command: "rg -n x" })), { parent: "p1" }),
    ).toEqual({
      kind: "entries",
      entries: [
        {
          id: "a1",
          kind: "tool_call",
          toolUseId: "t1",
          tool: "command",
          name: "Bash",
          text: "rg -n x",
          parent: "p1",
          at: "2026-12-09T03:00:00.000Z",
        },
      ],
    });
    // A nested row shows one line, so a subagent's result keeps only the line its summary needs.
    const output = "a.ts:1:x\nb.ts:2:x\n9 matches";
    expect(parseClaudeLine(sidechain(result(output)), { parent: "p1" })).toEqual({
      kind: "entries",
      entries: [
        {
          id: "u1",
          kind: "tool_result",
          toolUseId: "t1",
          status: "done",
          text: "9 matches",
          lineCount: 3,
          parent: "p1",
        },
      ],
    });
    expect(
      parseClaudeLine(sidechain(result("Exit code 2\nboom\nmore", {}, true)), { parent: "p1" }),
    ).toMatchObject({
      entries: [{ status: "failed", text: "boom", exitCode: 2 }],
    });
  });
});

describe("parseClaudeLine plan", () => {
  const at = "2026-12-11T02:00:00.000Z";
  const call = (uuid: string, name: string, input: Record<string, unknown>) =>
    JSON.stringify({
      type: "assistant",
      uuid,
      timestamp: at,
      message: { id: `m-${uuid}`, content: [{ type: "tool_use", id: `t-${uuid}`, name, input }] },
    });
  const result = (uuid: string, content: string, toolUseResult: unknown) =>
    JSON.stringify({
      type: "user",
      uuid,
      timestamp: at,
      message: { content: [{ type: "tool_result", tool_use_id: `t-${uuid}`, content }] },
      toolUseResult,
    });

  it("draws no rows for the task tools and reads each change from its result (Claude Code 2.1.229)", () => {
    expect(
      parseClaudeLine(
        call("c1", "TaskCreate", {
          subject: "Run pnpm check",
          description: "Run the full gate",
          activeForm: "Running pnpm check",
        }),
      ),
    ).toEqual({ kind: "ignored" });
    expect(
      parseClaudeLine(call("u1", "TaskUpdate", { taskId: "1", status: "in_progress" })),
    ).toEqual({ kind: "ignored" });
    expect(
      parseClaudeLine(
        result("r1", "Task #1 created successfully: Run pnpm check", {
          task: { id: "1", subject: "Run pnpm check" },
        }),
      ),
    ).toEqual({
      kind: "entries",
      entries: [
        {
          id: "r1",
          kind: "plan",
          replace: false,
          tasks: [{ key: "1", text: "Run pnpm check", status: "pending" }],
          at,
        },
      ],
    });
    expect(
      parseClaudeLine(
        result("r2", "Updated task #1 status", {
          success: true,
          taskId: "1",
          updatedFields: ["status"],
          statusChange: { from: "pending", to: "in_progress" },
        }),
      ),
    ).toEqual({
      kind: "entries",
      entries: [
        {
          id: "r2",
          kind: "plan",
          replace: false,
          tasks: [{ key: "1", status: "in_progress" }],
          at,
        },
      ],
    });
  });

  it("reads TodoWrite's whole list as the plan", () => {
    const todos = [
      { content: "Read the code", status: "completed", activeForm: "Reading the code" },
      { content: "Write the fix", status: "in_progress", activeForm: "Writing the fix" },
    ];
    expect(parseClaudeLine(call("w1", "TodoWrite", { todos }))).toEqual({
      kind: "entries",
      entries: [
        {
          id: "w1",
          kind: "plan",
          replace: true,
          tasks: [
            { key: "1", text: "Read the code", active: "Reading the code", status: "completed" },
            { key: "2", text: "Write the fix", active: "Writing the fix", status: "in_progress" },
          ],
          at,
        },
      ],
    });
  });

  it("keeps another tool's result as a result, even with a task-shaped toolUseResult", () => {
    const parsed = parseClaudeLine(
      result("r3", "file contents", { task: { id: "1", subject: "Run pnpm check" } }),
    );
    expect(parsed.kind === "entries" && parsed.entries[0]?.kind).toBe("tool_result");
    // An update that moved no status changes nothing on the board.
    const renamed = parseClaudeLine(
      result("r4", "Updated task #1 subject", {
        success: true,
        taskId: "1",
        updatedFields: ["subject"],
      }),
    );
    expect(renamed.kind === "entries" && renamed.entries[0]?.kind).toBe("tool_result");
  });
});

describe("Claude transcript branches (decision 0119)", () => {
  const user = (uuid: string, parentUuid: string | null, text: string) =>
    JSON.stringify({ type: "user", uuid, parentUuid, message: { role: "user", content: text } });
  const answer = (uuid: string, parentUuid: string, text: string) =>
    JSON.stringify({
      type: "assistant",
      uuid,
      parentUuid,
      message: { role: "assistant", content: [{ type: "text", text }] },
    });

  async function opening(lines: readonly string[]): Promise<string[]> {
    const dir = await mkdtemp(join(tmpdir(), "claude-branch-"));
    try {
      const path = join(dir, "t.jsonl");
      await writeFile(path, `${lines.join("\n")}\n`);
      const tail = await startTranscriptTail(path, () => undefined);
      tail.stop();
      return tail.initial.map((entry) => `${entry.kind}:${entry.text}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  it("drops a message Claude Code took back, as its next message follows the same record", async () => {
    // As Claude Code 2.1.345 writes it: stopped before the answer, the message stays in the file and the next one
    // follows the record before it.
    await expect(
      opening([
        user("u1", "h0", "first"),
        answer("a1", "u1", "done"),
        user("u2", "a1", "stopped early"),
        user("u3", "a1", "sent instead"),
      ]),
    ).resolves.toEqual(["user:first", "assistant:done", "user:sent instead"]);
  });

  it("drops everything after the point a rewind went back to", async () => {
    await expect(
      opening([
        user("u1", "h0", "first"),
        answer("a1", "u1", "one"),
        user("u2", "a1", "second"),
        answer("a2", "u2", "two"),
        user("u3", "h0", "first, again"),
      ]),
    ).resolves.toEqual(["user:first, again"]);
  });

  it("keeps messages that follow different records, and those without one", async () => {
    await expect(
      opening([
        user("u1", null, "first"),
        answer("a1", "u1", "one"),
        user("u2", null, "after a compaction"),
        user("u3", "u2", "next"),
      ]),
    ).resolves.toEqual(["user:first", "assistant:one", "user:after a compaction", "user:next"]);
  });
});

describe("parseClaudeLine question tool (decision 0119 §6)", () => {
  const asked = (questions: unknown) =>
    JSON.stringify({
      type: "assistant",
      uuid: "a1",
      message: {
        role: "assistant",
        content: [
          { type: "tool_use", id: "toolu_q", name: "AskUserQuestion", input: { questions } },
        ],
      },
    });
  const call = (line: string) => {
    const parsed = parseClaudeLine(line);
    return parsed.kind === "entries" ? parsed.entries[0] : undefined;
  };

  it("keeps the header, the question and each option's label and description for the request card", () => {
    const entry = call(
      asked([
        {
          question: "How should edits show?",
          header: "Diff preview",
          multiSelect: false,
          options: [
            { label: "Short diff (Recommended)", description: "First lines of each edit." },
            { label: "Folded", description: "One line per turn." },
          ],
        },
      ]),
    );
    expect(entry).toMatchObject({
      kind: "tool_call",
      name: "AskUserQuestion",
      ask: {
        header: "Diff preview",
        question: "How should edits show?",
        options: [
          { label: "Short diff (Recommended)", description: "First lines of each edit." },
          { label: "Folded", description: "One line per turn." },
        ],
      },
    });
    expect(entry?.kind === "tool_call" && entry.ask?.several).toBeUndefined();
  });

  it("marks several questions, or a multiple choice, as `several`", () => {
    const one = { question: "Which?", options: [{ label: "A" }, { label: "B" }] };
    expect(call(asked([one, one]))).toMatchObject({ ask: { question: "Which?", several: true } });
    expect(call(asked([{ ...one, multiSelect: true }]))).toMatchObject({ ask: { several: true } });
  });

  it("leaves a malformed input as a plain call", () => {
    expect(call(asked("not a list"))).not.toHaveProperty("ask");
  });
});
