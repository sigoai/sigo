import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TerminalLauncher } from "@sigo/layout/server";
import { CLAUDE_CHAT_LABEL } from "@sigo/terminals/contract";
import { afterEach, describe, expect, test } from "vitest";

import { withAgentChat } from "../src/workbench-agent-launch.ts";

// Claude Code from the create menu gets the PermissionRequest hook that gives its permission requests a card in Chat
// (decision 0141); that Claude Code runs it and the TUI still asks was checked live against 2.1.347.
describe("withAgentChat launches Claude Code", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });
  const reportsIn = () => {
    const folder = mkdtempSync(join(tmpdir(), "sigo-claude-chat-"));
    folders.push(folder);
    return join(folder, "reports");
  };
  const launcher = (args?: readonly string[]) =>
    ({
      agentLaunch: async () => args && { args, labels: {} },
    }) as unknown as TerminalLauncher;
  const settings = (args: readonly string[] | undefined) =>
    JSON.parse(args?.[args.indexOf("--settings") + 1] ?? "{}") as Record<string, unknown>;

  test("with the hook joined to Sigo's status line, labelled with the token it reports under", async () => {
    const reports = reportsIn();
    const own = ["--settings", JSON.stringify({ statusLine: { type: "command", command: "s" } })];
    const launch = await withAgentChat(
      launcher(own),
      { codexReports: reports },
      undefined,
    ).agentLaunch?.("claude", "/work");
    const token = launch?.labels[CLAUDE_CHAT_LABEL];
    expect(token).toMatch(/^[0-9a-f-]{36}$/);
    expect(settings(launch?.args)).toMatchObject({
      statusLine: { command: "s" },
      hooks: {
        PermissionRequest: [
          { hooks: [{ command: expect.stringContaining(`claude-${token}.permission.json`) }] },
        ],
      },
    });
    // The folder the hook writes into exists before Claude Code first asks, readable only by its owner.
    expect(statSync(reports).mode & 0o777).toBe(0o700);
  });

  test("with the hook alone when the person's status line could not be read", async () => {
    const launch = await withAgentChat(
      launcher(),
      { codexReports: reportsIn() },
      undefined,
    ).agentLaunch?.("claude", "/work");
    expect(settings(launch?.args)).toHaveProperty("hooks.PermissionRequest");
  });

  test("unchanged on another machine, whose reports Chat cannot read", async () => {
    const own = ["--settings", "{}"];
    const launch = await withAgentChat(
      launcher(own),
      { codexReports: reportsIn() },
      {},
    ).agentLaunch?.("claude", "/work");
    expect(launch).toEqual({ args: own, labels: {} });
  });
});
