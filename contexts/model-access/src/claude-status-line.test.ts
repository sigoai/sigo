import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  CLAUDE_SETTINGS_SCRIPT,
  claudeArgsFromSettings,
  claudeLaunchArgs,
  claudeStatusLineCommand,
  userClaudeStatusLine,
} from "./claude-status-line.ts";

// Shape from the statusline docs example (code.claude.com/docs/en/statusline).
const SUBSCRIBER_INPUT = JSON.stringify({
  model: { display_name: "Opus" },
  rate_limits: {
    five_hour: { used_percentage: 23.5, resets_at: 1738425600 },
    seven_day: { used_percentage: 41.2, resets_at: 1738857600 },
  },
});

function runStatusLine(command: string, home: string, input: string): Buffer {
  return execFileSync("/bin/sh", ["-c", command], {
    input,
    env: { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin" },
  });
}

function tempHome(): string {
  return mkdtempSync(join(tmpdir(), "sigo-claude-status-"));
}

describe("Claude Code status line command", () => {
  it("records the reading and prints the person's own status line byte for byte", () => {
    const home = tempHome();
    // The person's command sees the exact input and prints escape codes Sigo must not touch.
    const own = { type: "command", command: "wc -c | tr -d ' '; printf '\\033[1mbold\\033[0m'" };

    const output = runStatusLine(claudeStatusLineCommand(own), home, SUBSCRIBER_INPUT);

    expect(output.toString("utf8")).toBe(`${SUBSCRIBER_INPUT.length}\n\u001b[1mbold\u001b[0m`);
    const saved = readFileSync(join(home, ".sigo/agent-limits/claude-code.json"), "utf8");
    expect(saved.split("\n").slice(1).join("\n")).toBe(SUBSCRIBER_INPUT);
  });

  it("still runs the person's status line on the original input when it cannot save", () => {
    const own = { type: "command", command: "wc -c | tr -d ' '" };

    const output = runStatusLine(claudeStatusLineCommand(own), "/dev/null", SUBSCRIBER_INPUT);

    expect(output.toString("utf8")).toBe(`${SUBSCRIBER_INPUT.length}\n`);
  });

  it("prints nothing when the person has no status line, and keeps input without limits apart", () => {
    const home = tempHome();
    const apiKeyInput = JSON.stringify({ cost: { total_api_duration_ms: 1200 } });

    expect(runStatusLine(claudeStatusLineCommand(null), home, SUBSCRIBER_INPUT).length).toBe(0);
    runStatusLine(claudeStatusLineCommand(null), home, apiKeyInput);

    const dir = join(home, ".sigo/agent-limits");
    expect(readFileSync(join(dir, "claude-code.json"), "utf8")).toContain('"rate_limits"');
    expect(readFileSync(join(dir, "claude-code.unreported.json"), "utf8")).toContain(apiKeyInput);
  });
});

describe("Claude Code launch arguments", () => {
  it("pass the status line through --settings intact, quotes included", () => {
    const own = { type: "command", command: `echo "it's $((1 + 1))"`, padding: 0 };

    const [flag, settings] = claudeLaunchArgs(own);

    expect(flag).toBe("--settings");
    const statusLine = JSON.parse(settings ?? "").statusLine;
    expect(statusLine).toMatchObject({ type: "command", padding: 0 });
    const home = tempHome();
    expect(runStatusLine(statusLine.command, home, SUBSCRIBER_INPUT).toString("utf8")).toBe(
      "it's 2\n",
    );
  });
});

describe("starting Claude Code from a directory", () => {
  function argsFor(home: string, cwd: string): readonly string[] | undefined {
    const stdout = execFileSync("/bin/sh", ["-c", CLAUDE_SETTINGS_SCRIPT, "sh", cwd], {
      env: { HOME: home, PATH: "/usr/bin:/bin" },
    }).toString("utf8");
    return claudeArgsFromSettings(stdout);
  }

  it("wraps the status line the project sets over the person's own", () => {
    const home = tempHome();
    const project = tempHome();
    mkdirSync(join(home, ".claude"));
    mkdirSync(join(project, ".claude"));
    writeFileSync(
      join(home, ".claude/settings.json"),
      '{"statusLine":{"type":"command","command":"u"}}',
    );
    writeFileSync(
      join(project, ".claude/settings.json"),
      '{"statusLine":{"type":"command","command":"p"}}',
    );

    const args = argsFor(home, project);

    expect(args).toEqual(claudeLaunchArgs({ type: "command", command: "p" }));
  });

  it("adds Sigo's status line when no settings set one", () => {
    expect(argsFor(tempHome(), tempHome())).toEqual(claudeLaunchArgs(null));
  });

  it("starts Claude Code unchanged when a settings file is broken", () => {
    const home = tempHome();
    mkdirSync(join(home, ".claude"));
    writeFileSync(join(home, ".claude/settings.json"), "{ broken");

    expect(argsFor(home, tempHome())).toBeUndefined();
  });
});

describe("the person's own status line", () => {
  it("follows Claude Code's precedence: project local, then project, then user", () => {
    const user = JSON.stringify({ statusLine: { type: "command", command: "user" } });
    const project = JSON.stringify({ model: "x", statusLine: { type: "command", command: "p" } });

    expect(userClaudeStatusLine([undefined, project, user])?.command).toBe("p");
    expect(userClaudeStatusLine([undefined, JSON.stringify({ model: "x" }), user])?.command).toBe(
      "user",
    );
    expect(userClaudeStatusLine([undefined, undefined, undefined])).toBeNull();
  });

  it("is unknown when a settings file is not valid settings", () => {
    expect(userClaudeStatusLine(["{ not json", undefined, undefined])).toBeUndefined();
    expect(userClaudeStatusLine([JSON.stringify({ statusLine: { type: "x" } })])).toBeUndefined();
  });
});
