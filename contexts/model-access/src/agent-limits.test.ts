import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  AGENT_LIMIT_FILES_SCRIPT,
  AGY_USAGE_COMMAND,
  readAgentLimitFiles,
  readAgyUsage,
  withBotExhaustion,
  withResets,
} from "./agent-limits.ts";
import { claudeStatusLineCommand } from "./claude-status-line.ts";

function tempHome(): string {
  return mkdtempSync(join(tmpdir(), "sigo-agent-limits-"));
}

function sh(command: string, home: string, input = ""): string {
  return execFileSync("/bin/sh", ["-c", command], {
    input,
    env: { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin" },
  }).toString("utf8");
}

/** A Codex `token_count` rollout line as Codex 0.x writes it (captured 2026-12-10, trimmed). */
function codexTokenCount(timestamp: string, primary: unknown, secondary: unknown = null): string {
  return JSON.stringify({
    timestamp,
    type: "event_msg",
    payload: {
      type: "token_count",
      info: { total_token_usage: { input_tokens: 10 } },
      rate_limits: { limit_id: "codex", primary, secondary, plan_type: "prolite" },
    },
  });
}

describe("reading Agent limit files on a machine", () => {
  it("reads what Claude Code's status line saved and the newest Codex rollout", () => {
    const home = tempHome();
    const claudeInput = JSON.stringify({
      rate_limits: {
        five_hour: { used_percentage: 23.5, resets_at: 1738425600 },
        seven_day: { used_percentage: 41.2, resets_at: 1738857600 },
      },
    });
    sh(claudeStatusLineCommand(null), home, claudeInput);
    const yesterday = join(home, ".codex/sessions/2026/12/09");
    const today = join(home, ".codex/sessions/2026/12/10");
    mkdirSync(yesterday, { recursive: true });
    mkdirSync(today, { recursive: true });
    writeFileSync(
      join(yesterday, "rollout-a.jsonl"),
      `${codexTokenCount("2026-12-09T10:00:00.000Z", { used_percent: 10, window_minutes: 300, resets_at: 1 })}\n`,
    );
    // The newest file in the newest day wins; a tool output that merely mentions token_count does not count.
    writeFileSync(
      join(today, "rollout-old.jsonl"),
      `${codexTokenCount("2026-12-10T01:00:00.000Z", { used_percent: 50, window_minutes: 300, resets_at: 1 })}\n`,
    );
    writeFileSync(
      join(today, "rollout-new.jsonl"),
      [
        codexTokenCount(
          "2026-12-10T06:38:46.472Z",
          { used_percent: 88, window_minutes: 10080, resets_at: 1796889612 },
          { used_percent: 12.5, window_minutes: 300, resets_at: 1796800000 },
        ),
        JSON.stringify({ type: "response_item", payload: { output: '"type":"token_count"' } }),
      ].join("\n"),
    );
    utimesSync(join(today, "rollout-old.jsonl"), 1, 1);

    const limits = readAgentLimitFiles(sh(AGENT_LIMIT_FILES_SCRIPT, home));

    expect(limits["claude-code"]).toMatchObject({
      state: "reported",
      windows: [
        { kind: "session", label: null, usedPercent: 23.5, resetsAt: 1738425600_000 },
        { kind: "weekly", label: null, usedPercent: 41.2, resetsAt: 1738857600_000 },
      ],
    });
    expect(limits.codex).toEqual({
      state: "reported",
      reportedAt: Date.parse("2026-12-10T06:38:46.472Z"),
      windows: [
        { kind: "weekly", label: null, usedPercent: 88, resetsAt: 1796889612_000 },
        { kind: "session", label: null, usedPercent: 12.5, resetsAt: 1796800000_000 },
      ],
    });
  });

  it("reports nothing yet on a machine where neither agent has run", () => {
    const limits = readAgentLimitFiles(sh(AGENT_LIMIT_FILES_SCRIPT, tempHome()));

    expect(limits).toEqual({ "claude-code": { state: "none" }, codex: { state: "none" } });
  });

  it("tells a sign-in without limits apart from an agent that has not answered yet", () => {
    const home = tempHome();
    // At session start Claude Code runs the status line before any API response.
    sh(claudeStatusLineCommand(null), home, JSON.stringify({ cost: { total_api_duration_ms: 0 } }));
    expect(readAgentLimitFiles(sh(AGENT_LIMIT_FILES_SCRIPT, home))["claude-code"]).toEqual({
      state: "none",
    });

    sh(
      claudeStatusLineCommand(null),
      home,
      JSON.stringify({ cost: { total_api_duration_ms: 900 } }),
    );
    expect(readAgentLimitFiles(sh(AGENT_LIMIT_FILES_SCRIPT, home))["claude-code"]).toMatchObject({
      state: "unreported",
    });
  });

  it("keeps the windows Claude Code sent and skips fields it does not know or cannot read", () => {
    const home = tempHome();
    const input = JSON.stringify({
      rate_limits: {
        five_hour: { used_percentage: "high", resets_at: 1738425600 },
        seven_day: { used_percentage: 41.2, resets_at: 1738857600 },
        spend_limit: { used_usd: 12, limit_usd: 50 },
      },
    });
    sh(claudeStatusLineCommand(null), home, input);

    expect(readAgentLimitFiles(sh(AGENT_LIMIT_FILES_SCRIPT, home))["claude-code"]).toMatchObject({
      state: "reported",
      windows: [{ kind: "weekly", label: null, usedPercent: 41.2, resetsAt: 1738857600_000 }],
    });
    expect(readAgentLimitFiles("garbage")).toEqual({
      "claude-code": { state: "none" },
      codex: { state: "none" },
    });
  });

  it("reads a Codex sign-in that reports no limits", () => {
    const home = tempHome();
    const day = join(home, ".codex/sessions/2026/12/10");
    mkdirSync(day, { recursive: true });
    writeFileSync(
      join(day, "rollout-x.jsonl"),
      JSON.stringify({
        timestamp: "2026-12-10T06:00:00.000Z",
        type: "event_msg",
        payload: { type: "token_count", info: null, rate_limits: null },
      }),
    );

    expect(readAgentLimitFiles(sh(AGENT_LIMIT_FILES_SCRIPT, home)).codex).toEqual({
      state: "unreported",
      reportedAt: Date.parse("2026-12-10T06:00:00.000Z"),
    });
  });
});

/** `agy -p /usage --output-format json` from agy 1.5.28, captured 2026-12-10 (text fields trimmed). */
const AGY_USAGE = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  response: "",
  duration_seconds: 2,
  num_turns: 0,
  usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
  command: {
    name: "usage",
    data: {
      description: "",
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              window: "weekly",
              remaining_fraction: 0.6012782454490662,
              reset_time: "2026-12-14T02:01:35Z",
            },
            {
              id: "gemini-5h",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "2026-12-10T13:27:23Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-5h",
              window: "5h",
              remaining_fraction: 0.62,
              reset_time: "1970-01-01T00:00:00Z",
            },
            { id: "3p-x", window: "5h", remaining_fraction: 0, disabled: true },
          ],
        },
      ],
    },
  },
});

describe("reading agy /usage", () => {
  it("turns every enabled bucket into a window labelled with its group", () => {
    expect(readAgyUsage(`agy: checking for updates\n${AGY_USAGE}\n`, 5_000)).toEqual({
      state: "reported",
      reportedAt: 5_000,
      windows: [
        {
          kind: "weekly",
          label: "Gemini Models",
          usedPercent: 40,
          resetsAt: Date.parse("2026-12-14T02:01:35Z"),
        },
        {
          kind: "session",
          label: "Gemini Models",
          usedPercent: 0,
          resetsAt: Date.parse("2026-12-10T13:27:23Z"),
        },
        { kind: "session", label: "Claude and GPT models", usedPercent: 38, resetsAt: null },
      ],
    });
  });

  it("flags a reply that ran a model turn, and ignores anything that is not a usage reply", () => {
    const turn = JSON.stringify({ ...JSON.parse(AGY_USAGE), num_turns: 1 });

    expect(readAgyUsage(turn, 1)).toBe("model-turn");
    expect(readAgyUsage('{"status":"ERROR","error":"sign in"}', 1)).toBeUndefined();
    expect(readAgyUsage("", 1)).toBeUndefined();
  });
});

describe("asking agy for /usage", () => {
  /** Runs the command with a stand-in `agy` that reports `version` and logs how it was called. */
  function askAgy(version: string): { output: string; calls: string } {
    const bin = tempHome();
    writeFileSync(
      join(bin, "agy"),
      `#!/bin/sh\nprintf '%s|%s\\n' "$*" "$AGY_CLI_DISABLE_AUTO_UPDATE" >> "${bin}/calls"\n[ "$1" = --version ] && echo "${version}" && exit 0\necho '{"status":"SUCCESS"}'\n`,
      { mode: 0o755 },
    );
    const output = execFileSync("/bin/sh", ["-c", `exec 4>&1; ${AGY_USAGE_COMMAND}`], {
      env: { PATH: `${bin}:/usr/bin:/bin` },
    }).toString("utf8");
    return { output, calls: execFileSync("cat", [join(bin, "calls")]).toString("utf8") };
  }

  it("asks agy 1.1.11 and later with self-update off", () => {
    expect(askAgy("1.5.28")).toEqual({
      output: '{"status":"SUCCESS"}\n',
      calls: "--version|\n-p /usage --output-format json --print-timeout 20s|true\n",
    });
  });

  it("never asks an agy old enough to spend a model turn on /usage", () => {
    for (const version of ["1.1.10", "1.0.3", "0.9.0", "unknown"]) {
      expect(askAgy(version)).toEqual({ output: "", calls: "--version|\n" });
    }
  });
});

describe("what a reading shows now", () => {
  const reading = {
    state: "reported",
    reportedAt: 1_000,
    windows: [
      { kind: "session", label: null, usedPercent: 100, resetsAt: 5_000 },
      { kind: "weekly", label: null, usedPercent: 70, resetsAt: 90_000 },
    ],
  } as const;

  it("shows a window whose reset time has passed as reset", () => {
    expect(withResets(reading, 6_000)).toEqual({
      ...reading,
      windows: [
        { kind: "session", label: null, usedPercent: 0, resetsAt: 5_000 },
        { kind: "weekly", label: null, usedPercent: 70, resetsAt: 90_000 },
      ],
    });
  });

  it("shows a limit a Bot hit as used up until it resets", () => {
    expect(withBotExhaustion({ state: "none" }, { exhaustedAt: 3_000, resetsAt: null })).toEqual({
      state: "reported",
      reportedAt: 3_000,
      windows: [{ kind: "other", label: null, usedPercent: 100, resetsAt: null }],
    });
    // A reading that already shows the limit used up stays as the agent reported it.
    expect(withBotExhaustion(reading, { exhaustedAt: 3_000, resetsAt: 5_000 })).toBe(reading);
  });
});
