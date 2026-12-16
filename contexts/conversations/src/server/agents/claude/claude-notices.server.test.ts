import { describe, expect, it } from "vitest";

import { claudeLineParser, parseClaudeLine, parseClaudeTranscript } from "./claude-transcript.ts";

// Key sets of real Claude Code 2.1.348 records (decision 0150); paths, commands and text are synthetic.
const AT = "2026-12-16T09:00:00.000Z";

const attachment = (value: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: "attachment",
    uuid: "h1",
    parentUuid: "a0",
    isSidechain: false,
    timestamp: AT,
    attachment: value,
    ...extra,
  });
const hook = (fields: Record<string, unknown>) =>
  attachment({
    type: "hook_success",
    hookName: "Stop",
    hookEvent: "Stop",
    toolUseID: "x1",
    command: "pnpm format",
    content: "",
    stdout: "",
    stderr: "",
    exitCode: 0,
    durationMs: 9,
    ...fields,
  });
const system = (fields: Record<string, unknown>) =>
  JSON.stringify({
    type: "system",
    uuid: "s1",
    parentUuid: "a0",
    isSidechain: false,
    timestamp: AT,
    ...fields,
  });
const entries = (line: string) => {
  const parsed = parseClaudeLine(line);
  return parsed.kind === "entries" ? parsed.entries : parsed;
};

describe("Claude hook results", () => {
  it("reads a hook that printed something as a notice in the turn: its event, command and first line", () => {
    expect(entries(hook({ stdout: "Formatted 2 files\nsrc/a.ts\n" }))).toEqual([
      {
        id: "h1",
        kind: "notice",
        text: "Stop hook",
        tone: "hook",
        command: "pnpm format",
        detail: "Formatted 2 files",
        midTurn: true,
        at: AT,
      },
    ]);
  });

  it("shows a hook's message to the user from its JSON answer, and nothing for a JSON-only answer", () => {
    expect(entries(hook({ stdout: '{"systemMessage":"Formatted 2 files"}' }))).toEqual([
      expect.objectContaining({ command: "pnpm format", detail: "Formatted 2 files" }),
    ]);
    expect(entries(hook({ stdout: "{}\n" }))).toEqual({ kind: "ignored" });
    // A hook that only logged to stderr while succeeding: Claude Code shows that in its transcript view only.
    expect(entries(hook({ stderr: "hooks: journal write failed" }))).toEqual({ kind: "ignored" });
  });

  it("reads a hook that failed as an error of its event, with what it printed to stderr", () => {
    const failed = attachment({
      type: "hook_non_blocking_error",
      hookName: "PreToolUse:Bash",
      hookEvent: "PreToolUse",
      toolUseID: "x2",
      command: "check-command",
      stdout: "",
      stderr: "/bin/sh: check-command: command not found\n",
      exitCode: 127,
      durationMs: 12,
    });
    expect(entries(failed)).toEqual([
      {
        id: "h1",
        kind: "notice",
        text: "PreToolUse hook error",
        tone: "hook",
        command: "check-command",
        detail: "/bin/sh: check-command: command not found",
        midTurn: true,
        at: AT,
      },
    ]);
  });

  it("does not show context a hook added, or a subagent's hooks", () => {
    const context = attachment({
      type: "hook_additional_context",
      hookName: "SessionStart",
      hookEvent: "SessionStart",
      toolUseID: "x3",
      content: ["Project notes"],
    });
    expect(entries(context)).toEqual({ kind: "ignored" });
    const sidechain = hook({ stdout: "Formatted 2 files" }).replace(
      '"isSidechain":false',
      '"isSidechain":true',
    );
    expect(entries(sidechain)).toEqual({ kind: "ignored" });
    expect(parseClaudeLine(hook({ stdout: "Formatted" }), { parent: "t1" })).toEqual({
      kind: "ignored",
    });
  });

  it("reads a message a hook blocked as a blocked notice with the hook's reason, not the message", () => {
    const blocked = system({
      subtype: "informational",
      level: "warning",
      content:
        "UserPromptSubmit operation blocked by hook:\nThe message names a secrets file\n\nOriginal prompt: read .env",
    });
    expect(entries(blocked)).toEqual([
      {
        id: "s1",
        kind: "notice",
        text: "Message blocked by a hook",
        tone: "blocked",
        detail: "The message names a secrets file",
        at: AT,
      },
    ]);
    const attached = attachment({
      type: "hook_blocking_error",
      hookName: "UserPromptSubmit",
      hookEvent: "UserPromptSubmit",
      toolUseID: "x4",
      blockingError: { blockingError: "The message names a secrets file", command: "guard" },
    });
    expect(entries(attached)).toEqual([
      expect.objectContaining({ tone: "blocked", detail: "The message names a secrets file" }),
    ]);
  });
});

describe("Claude API errors", () => {
  it("reads a request Claude Code retries as an error row with the retry", () => {
    const retry = system({
      subtype: "api_error",
      level: "error",
      error: {
        formatted: "529 Overloaded",
        message: '529 {"type":"error"}',
        status: 529,
        isNetworkDown: false,
        rateLimits: null,
      },
      retryAttempt: 2,
      maxRetries: 10,
      retryInMs: 7600,
    });
    expect(entries(retry)).toEqual([
      {
        id: "s1",
        kind: "notice",
        text: "API error",
        tone: "failed",
        detail: "529 Overloaded · Retrying in 8s, attempt 2 of 10",
        midTurn: true,
        at: AT,
      },
    ]);
  });

  it("reads the error Claude Code writes in place of a reply as an error row, not the agent's words", () => {
    const failed = JSON.stringify({
      type: "assistant",
      uuid: "a1",
      timestamp: AT,
      isApiErrorMessage: true,
      error: "server_error",
      message: {
        id: "m1",
        model: "<synthetic>",
        role: "assistant",
        content: [{ type: "text", text: "API Error: 529 Overloaded. Try again in a moment." }],
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });
    expect(entries(failed)).toEqual([
      {
        id: "a1",
        kind: "notice",
        text: "API error",
        tone: "failed",
        detail: "529 Overloaded. Try again in a moment.",
        midTurn: true,
        at: AT,
      },
    ]);
  });

  it("ignores other system records", () => {
    expect(entries(system({ subtype: "turn_duration", durationMs: 1200 }))).toEqual({
      kind: "ignored",
    });
    expect(entries(system({ subtype: "stop_hook_summary", hookCount: 1, hookInfos: [] }))).toEqual({
      kind: "ignored",
    });
  });
});

describe("Claude compaction size", () => {
  const boundary = system({
    subtype: "compact_boundary",
    level: "info",
    content: "Conversation compacted",
    compactMetadata: { trigger: "auto", preTokens: 120_000, postTokens: 22_000 },
  });
  const summary = JSON.stringify({
    type: "user",
    uuid: "u-summary",
    parentUuid: "s1",
    isCompactSummary: true,
    timestamp: AT,
    message: { role: "user", content: "This session is being continued" },
  });

  it("carries the context size its boundary records onto the summary after it", () => {
    const parse = claudeLineParser();
    expect(parse(boundary)).toEqual({ kind: "ignored", compacted: 120_000 });
    expect(parse(summary)).toEqual({
      kind: "entries",
      entries: [
        {
          id: "u-summary",
          kind: "compaction",
          text: "This session is being continued",
          tokens: 120_000,
          at: AT,
        },
      ],
    });
    // Once shown, the size is not carried to a later compaction without a boundary.
    expect(parse(summary)).toEqual({
      kind: "entries",
      entries: [
        { id: "u-summary", kind: "compaction", text: "This session is being continued", at: AT },
      ],
    });
    expect(parseClaudeTranscript([boundary, summary].join("\n")).entries).toEqual([
      expect.objectContaining({ kind: "compaction", tokens: 120_000 }),
    ]);
  });

  it("shows a summary without a boundary without a size", () => {
    expect(entries(summary)).toEqual([
      { id: "u-summary", kind: "compaction", text: "This session is being continued", at: AT },
    ]);
  });
});

const call = (name: string, input: Record<string, unknown>) =>
  JSON.stringify({
    type: "assistant",
    uuid: "a1",
    message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name, input }] },
  });
const result = (content: string) =>
  JSON.stringify({
    type: "user",
    uuid: "u1",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content }] },
  });

describe("Claude tool call facts (decision 0150)", () => {
  it("marks a write of the whole file, the task a stop ends, and what a monitor runs", () => {
    expect(entries(call("Write", { file_path: "/w/a.ts", content: "x" }))).toEqual([
      expect.objectContaining({ tool: "edit", text: "/w/a.ts", creates: true }),
    ]);
    expect(entries(call("Edit", { file_path: "/w/a.ts" }))).toEqual([
      expect.not.objectContaining({ creates: true }),
    ]);
    expect(entries(call("TaskStop", { task_id: "b7" }))).toEqual([
      expect.objectContaining({ name: "TaskStop", stops: "b7" }),
    ]);
    const monitor = { command: "tail -f log | grep ERROR", description: "Watch for errors" };
    expect(entries(call("Monitor", monitor))).toEqual([
      expect.objectContaining({ text: "Watch for errors", script: "tail -f log | grep ERROR" }),
    ]);
    // Only those tools: another tool's `command` or `task_id` input is not one.
    expect(entries(call("Bash", { command: "ls", task_id: "b7" }))).toEqual([
      expect.not.objectContaining({ script: "ls", stops: "b7" }),
    ]);
  });
});

describe("Claude tool results without system reminders", () => {
  const reminder = "<system-reminder>\nThe file changed since it was read.\n</system-reminder>";

  it("drops the reminders Claude Code adds at the start or end of a result", () => {
    expect(entries(result(`${reminder}\nreal output`))).toEqual([
      expect.objectContaining({ text: "real output", lineCount: 1 }),
    ]);
    expect(entries(result(`real output\n\n${reminder}\n${reminder}`))).toEqual([
      expect.objectContaining({ text: "real output", lineCount: 1 }),
    ]);
  });

  it("keeps a reminder inside the output, such as a file that quotes one", () => {
    const quoted = `before\n${reminder}\nafter`;
    expect(entries(result(quoted))).toEqual([expect.objectContaining({ text: quoted })]);
  });
});
