import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CoreSessions } from "@sigo/environment/server";
import {
  AGENT_LIMIT_FILES_SCRIPT,
  AGENT_LIMITS_PATH,
  AGY_USAGE_COMMAND,
  claudeLaunchArgs,
} from "@sigo/model-access/contract";
import { TerminalControl } from "@sigo/terminals/server";
import { describe, expect, it } from "vitest";

import { createAgentLimitsReader, type AgentLimitsExec } from "../src/agent-limits.ts";
import { coreTerminalLauncher, handleWorkbenchApi, TerminalReruns } from "../src/workbench.ts";

const NOW = Date.parse("2026-12-10T08:00:00.000Z");
const IN_AN_HOUR = NOW + 3_600_000;

function agyReply(remaining: number): string {
  return JSON.stringify({
    status: "SUCCESS",
    num_turns: 0,
    conversation_id: "",
    command: {
      name: "usage",
      data: {
        groups: [
          { name: "Gemini Models", buckets: [{ window: "5h", remaining_fraction: remaining }] },
        ],
      },
    },
  });
}

/** A machine whose home holds `codexLine` as its newest Codex rollout; agy answers with `agy()`. */
function machine(options: { codexLine?: string; agy?: () => string } = {}) {
  const home = mkdtempSync(join(tmpdir(), "sigo-host-daemon-limits-"));
  if (options.codexLine) {
    const day = join(home, ".codex/sessions/2026/12/10");
    mkdirSync(day, { recursive: true });
    writeFileSync(join(day, "rollout-a.jsonl"), `${options.codexLine}\n`);
  }
  const calls = { files: 0, agy: 0 };
  const exec: AgentLimitsExec = async (argv) => {
    if (argv.at(-1) === AGY_USAGE_COMMAND) {
      calls.agy += 1;
      return options.agy?.() ?? "";
    }
    expect(argv).toEqual(["/bin/sh", "-c", AGENT_LIMIT_FILES_SCRIPT]);
    calls.files += 1;
    return execFileSync("/bin/sh", ["-c", AGENT_LIMIT_FILES_SCRIPT], {
      env: { HOME: home, PATH: "/usr/bin:/bin" },
    }).toString("utf8");
  };
  return { exec, calls };
}

function codexUsedUp(resetsAtSeconds: number): string {
  return JSON.stringify({
    timestamp: "2026-12-10T07:59:00.000Z",
    type: "event_msg",
    payload: {
      type: "token_count",
      rate_limits: {
        primary: { used_percent: 100, window_minutes: 300, resets_at: resetsAtSeconds },
        secondary: null,
      },
    },
  });
}

const signal = new AbortController().signal;

describe("Agent limits reader", () => {
  it("asks agy at most once every 5 minutes per core, sharing a query already running", async () => {
    let now = NOW;
    const reader = createAgentLimitsReader({ now: () => now });
    const { exec, calls } = machine({ agy: () => agyReply(0.25) });
    const read = () =>
      reader.read({ coreId: "core-a", local: true, agents: ["antigravity"], exec, signal });

    const [first] = await Promise.all([read(), read()]);
    now += 4 * 60_000;
    await read();

    expect(calls).toEqual({ files: 0, agy: 1 });
    expect(first.antigravity).toEqual({
      state: "reported",
      reportedAt: NOW,
      windows: [{ kind: "session", label: "Gemini Models", usedPercent: 75, resetsAt: null }],
    });

    now += 2 * 60_000;
    await read();
    await reader.read({ coreId: "core-b", local: false, agents: ["antigravity"], exec, signal });
    expect(calls.agy).toBe(3);
  });

  it("stops asking agy on a core once a reply shows it ran a model turn", async () => {
    let now = NOW;
    const reader = createAgentLimitsReader({ now: () => now });
    const turn = JSON.stringify({ ...JSON.parse(agyReply(0.5)), num_turns: 1 });
    const { exec, calls } = machine({ agy: () => turn });

    await reader.read({ coreId: "core-a", local: true, agents: ["antigravity"], exec, signal });
    now += 60 * 60_000;
    const later = await reader.read({
      coreId: "core-a",
      local: true,
      agents: ["antigravity"],
      exec,
      signal,
    });

    expect(calls.agy).toBe(1);
    expect(later.antigravity).toEqual({ state: "none" });
  });

  it("reads Claude Code and Codex from files without asking agy", async () => {
    const reader = createAgentLimitsReader({ now: () => NOW });
    const { exec, calls } = machine();

    const limits = await reader.read({
      coreId: "core-a",
      local: true,
      agents: ["claude-code", "codex"],
      exec,
      signal,
    });

    expect(limits).toEqual({ "claude-code": { state: "none" }, codex: { state: "none" } });
    expect(calls).toEqual({ files: 1, agy: 0 });
  });

  it("leaves out agents whose source could not be read", async () => {
    const reader = createAgentLimitsReader({ now: () => NOW });

    const limits = await reader.read({
      coreId: "core-a",
      local: true,
      agents: ["claude-code", "codex", "antigravity"],
      exec: async () => undefined,
      signal,
    });

    expect(limits).toEqual({});
  });
});

describe("Agent limits and Bots", () => {
  function quota(exhaustion?: { exhaustedAt: number; resetsAt: number | null }) {
    const reported: [string, number][] = [];
    return {
      reported,
      port: {
        exhaustion: (agent: string) => (agent === "codex" ? exhaustion : undefined),
        report: (agent: string, resetsAt: number) => {
          reported.push([agent, resetsAt]);
        },
      },
    };
  }

  it("pauses Bots when this computer's reading shows a limit used up", async () => {
    const bots = quota();
    const reader = createAgentLimitsReader({ now: () => NOW, quota: bots.port });
    const resetsAt = Math.floor(IN_AN_HOUR / 1000);
    const { exec } = machine({ codexLine: codexUsedUp(resetsAt) });

    await reader.read({ coreId: "core-a", local: true, agents: ["codex"], exec, signal });
    await reader.read({ coreId: "remote", local: false, agents: ["codex"], exec, signal });

    expect(bots.reported).toEqual([["codex", resetsAt * 1000]]);
  });

  it("shows a limit a Bot ran into as used up on this computer only", async () => {
    const bots = quota({ exhaustedAt: NOW - 1000, resetsAt: IN_AN_HOUR });
    const reader = createAgentLimitsReader({ now: () => NOW, quota: bots.port });
    const { exec } = machine();

    const local = await reader.read({ coreId: "a", local: true, agents: ["codex"], exec, signal });
    const remote = await reader.read({
      coreId: "b",
      local: false,
      agents: ["codex"],
      exec,
      signal,
    });

    expect(local.codex).toEqual({
      state: "reported",
      reportedAt: NOW - 1000,
      windows: [{ kind: "other", label: null, usedPercent: 100, resetsAt: IN_AN_HOUR }],
    });
    expect(remote.codex).toEqual({ state: "none" });
    expect(bots.reported).toEqual([]);
  });

  it("shows a used-up window as reset once its reset time passes", async () => {
    const reader = createAgentLimitsReader({ now: () => NOW });
    const { exec } = machine({ codexLine: codexUsedUp(Math.floor((NOW - 60_000) / 1000)) });

    const limits = await reader.read({ coreId: "a", local: true, agents: ["codex"], exec, signal });

    expect(limits.codex).toMatchObject({ windows: [{ usedPercent: 0 }] });
  });
});

describe("Agent limits route", () => {
  async function post(
    body: unknown,
    {
      reader = true,
      active = true,
      proof = true,
    }: { reader?: boolean; active?: boolean; proof?: boolean } = {},
  ) {
    const coreSessions = new CoreSessions(() => {
      throw new Error("This test does not connect to a core.");
    });
    const response = await handleWorkbenchApi(
      { method: "POST", path: AGENT_LIMITS_PATH, json: async () => body },
      {
        coreSessions,
        environmentId: "env-1",
        terminalControl: new TerminalControl(coreSessions, "env-1"),
        reruns: new TerminalReruns(coreSessions, "env-1"),
        ...(reader && { agentLimits: createAgentLimitsReader() }),
      },
      {
        controlScopeId: "scope",
        mayControl: () => true,
        holder: () => ({ kind: "computer" }),
        active: () => active,
        authorize: (purpose) => (proof && purpose === "layout-read" ? undefined : "invalid_proof"),
        watch: () => () => {},
      },
    );
    return { status: response.status, body: await response.json() };
  }

  it("refuses callers without a session or a layout-read proof", async () => {
    expect(await post({ coreId: "c" }, { active: false })).toEqual({
      status: 401,
      body: { error: "session_required" },
    });
    expect(await post({ coreId: "c" }, { proof: false })).toEqual({
      status: 403,
      body: { error: "invalid_proof" },
    });
  });

  it("rejects an unknown agent and answers 501 when the Host daemon cannot read limits", async () => {
    expect(await post({ coreId: "c", agents: ["opencode"] })).toEqual({
      status: 400,
      body: { error: "invalid_request" },
    });
    expect(await post({ coreId: "c" }, { reader: false })).toEqual({
      status: 501,
      body: { error: "agent_limits_unavailable" },
    });
  });
});

describe("starting Claude Code from the Create menu", () => {
  const launcher = (home: string) =>
    coreTerminalLauncher(
      { terminal: async () => undefined, run: async () => "t1", kill: async () => {} },
      undefined,
      "core",
      AbortSignal.timeout(10_000),
      home,
    );

  it("wraps the project's status line and leaves other agents unchanged", async () => {
    const project = mkdtempSync(join(tmpdir(), "sigo-claude-project-"));
    mkdirSync(join(project, ".claude"));
    writeFileSync(
      join(project, ".claude/settings.json"),
      JSON.stringify({ statusLine: { type: "command", command: "my-status" } }),
    );

    const agentLaunch = launcher(project).agentLaunch;
    expect(await agentLaunch?.("claude", project)).toEqual({
      args: claudeLaunchArgs({ type: "command", command: "my-status" }),
      labels: {},
    });
    expect(await agentLaunch?.("codex", project)).toBeUndefined();
  });
});
