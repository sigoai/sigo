import { describe, expect, it } from "vitest";

import {
  claudePermissionEntry,
  claudePermissionPath,
  claudePermissionSettings,
} from "./server/claude-permission.ts";

const at = new Date("2026-12-15T03:00:00.000Z");
/** Key set of what Claude Code 2.1.347 piped to the PermissionRequest hook (captured 2026-12-15); text is synthetic. */
const report = (tool_name: string, tool_input: Record<string, unknown>) => ({
  session_id: "s1",
  transcript_path: "/x.jsonl",
  cwd: "/work",
  prompt_id: "p1",
  permission_mode: "default",
  hook_event_name: "PermissionRequest",
  tool_name,
  tool_input,
  permission_suggestions: [],
});

describe("claudePermissionEntry (decision 0141)", () => {
  it("offers `1. Yes`, always first, and Esc for `No`, and shows the exact command", () => {
    expect(
      claudePermissionEntry(
        report("Bash", { command: "touch probe.txt", description: "Create the probe file" }),
        "s1",
        at,
      ),
    ).toEqual({
      id: "claude-permission-1797303600000",
      kind: "permission",
      toolUseId: "claude-permission-1797303600000",
      question: "Create the probe file",
      options: [{ key: "1", text: "Yes" }],
      escape: "No",
      command: "touch probe.txt",
      at: "2026-12-15T03:00:00.000Z",
    });
  });

  it("shows an edit's or a write's lines under the file, relative to the project", () => {
    expect(
      claudePermissionEntry(
        report("Edit", { file_path: "/work/a.txt", old_string: "one\ntwo", new_string: "one\n2" }),
        "s1",
        at,
      ),
    ).toMatchObject({
      question: "Make this edit to a.txt?",
      files: [{ path: "a.txt", change: "update", lines: [" one", "-two", "+2"] }],
    });
    expect(
      claudePermissionEntry(report("Write", { file_path: "/work/n.md", content: "hi" }), "s1", at),
    ).toMatchObject({
      question: "Write to n.md?",
      files: [{ path: "n.md", change: "add", lines: ["+hi"] }],
    });
  });

  it("names an MCP tool and a fetch", () => {
    expect(claudePermissionEntry(report("mcp__probe__ping", {}), "s1", at)).toMatchObject({
      question: "Allow probe to run ping?",
    });
    expect(
      claudePermissionEntry(report("WebFetch", { url: "https://example.com" }), "s1", at),
    ).toMatchObject({ question: "Fetch https://example.com?" });
  });

  it("leaves the question tool to the transcript, plan approval to bare keys, and other conversations alone", () => {
    expect(
      claudePermissionEntry(report("AskUserQuestion", { questions: [] }), "s1", at),
    ).toBeUndefined();
    expect(claudePermissionEntry(report("ExitPlanMode", { plan: "x" }), "s1", at)).toBeUndefined();
    expect(claudePermissionEntry(report("Bash", { command: "ls" }), "s2", at)).toBeUndefined();
    expect(claudePermissionEntry({ hook_event_name: "Stop" }, "s1", at)).toBeUndefined();
  });
});

describe("claudePermissionSettings", () => {
  const path = "/reports/claude-x.permission.json";
  const hook = (args: readonly string[] | undefined) =>
    JSON.parse(args?.[args.indexOf("--settings") + 1] ?? "{}") as Record<string, unknown>;

  it("joins Sigo's status line settings, which stay as they were", () => {
    const own = ["--settings", JSON.stringify({ statusLine: { type: "command", command: "x" } })];
    const args = claudePermissionSettings(own, path);
    expect(args).toHaveLength(2);
    expect(hook(args)).toEqual({
      statusLine: { type: "command", command: "x" },
      hooks: {
        PermissionRequest: [
          {
            matcher: "*",
            hooks: [
              {
                type: "command",
                // Written beside the report and renamed in, printing nothing, so Claude Code asks as before.
                command: `cat > '${path}.tmp' && mv '${path}.tmp' '${path}'`,
                timeout: 10,
              },
            ],
          },
        ],
      },
    });
  });

  it("adds its own settings when there are none, and refuses a path a shell would read differently", () => {
    expect(hook(claudePermissionSettings([], path))).toHaveProperty("hooks.PermissionRequest");
    expect(claudePermissionSettings([], "/a\\b")).toBeUndefined();
    expect(claudePermissionSettings(["--settings", "{not json"], path)).toBeUndefined();
  });

  it("names a report path only for a launch token", () => {
    expect(claudePermissionPath("/r", "0b0e7c4e-8f31-4b8e-9d4c-6a1f8c2d3e4f")).toBe(
      "/r/claude-0b0e7c4e-8f31-4b8e-9d4c-6a1f8c2d3e4f.permission.json",
    );
    expect(claudePermissionPath("/r", "../../etc/passwd")).toBeUndefined();
  });
});
