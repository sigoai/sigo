import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { CoreSessions, EnvironmentProjection } from "@sigo/environment/server";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createBotRunSupervisor } from "../src/bot-run-supervisor.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createFakeCoreSessions() {
  const spawnedCalls: Array<{ cwd: string; argv: readonly string[] }> = [];
  const killedAddresses: string[] = [];
  const fakeCore = {
    coreId: "core-worktree-test",
    machine: undefined,
    async run(params: { cwd: string; argv: readonly string[] }) {
      spawnedCalls.push({ cwd: params.cwd, argv: params.argv });
      return `term-${spawnedCalls.length}`;
    },
    async kill(address: string) {
      killedAddresses.push(address);
    },
    async input() {
      // no-op
    },
  };

  const coreSessions = {
    async list() {
      return [fakeCore];
    },
    async find(coreId: string) {
      return coreId === fakeCore.coreId ? fakeCore : undefined;
    },
  } as unknown as CoreSessions;

  const projection = {
    subscribeDeltas: vi.fn(() => () => {}),
    currentDeltas: vi.fn(() => []),
  } as unknown as EnvironmentProjection;

  return { coreSessions, projection, spawnedCalls, killedAddresses };
}

describe("BotRunSupervisor isolated Git worktrees", () => {
  test("creates an isolated detached Git worktree under stateDirectory for git repos and cleans it up on stopRun", async () => {
    const root = mkdtempSync(join(tmpdir(), "sigo-bot-worktree-test-"));
    tempDirs.push(root);
    const stateDirectory = join(root, "state");
    const repoDir = join(root, "repo");
    mkdirSync(repoDir, { recursive: true });

    execFileSync("git", ["init", "-q"], { cwd: repoDir });
    execFileSync("git", ["config", "user.email", "test@sigo.local"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "Sigo Test"], { cwd: repoDir });
    writeFileSync(join(repoDir, "README.md"), "# Test Repo\n");
    execFileSync("git", ["add", "README.md"], { cwd: repoDir });
    execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: repoDir });

    const { coreSessions, projection, spawnedCalls, killedAddresses } = createFakeCoreSessions();
    const supervisor = createBotRunSupervisor({
      environmentId: "env-worktree",
      stateDirectory,
      coreSessions,
      projection,
      getBots: () => undefined,
    });

    const spawned = await supervisor.spawnRun({
      botId: "bot_1",
      taskId: "task_1",
      taskNumber: 1,
      runId: "run_isolated_1",
      title: "Fix bug",
      agentDriver: "claude-code",
      cwd: repoDir,
    });

    const expectedWorktree = join(stateDirectory, "bot-worktrees", "bot_1", "run_isolated_1");
    expect(spawned.worktreePath).toBe(expectedWorktree);
    expect(spawnedCalls[0]?.cwd).toBe(expectedWorktree);
    expect(existsSync(join(expectedWorktree, "README.md"))).toBe(true);
    expect(realpathSync(expectedWorktree)).not.toBe(realpathSync(repoDir));

    // Stopping the run kills the terminal and removes the isolated Git worktree cleanly.
    await supervisor.stopRun({
      environmentId: "env-worktree",
      coreId: spawned.coreId,
      address: spawned.terminalAddress,
    });
    expect(killedAddresses).toEqual([spawned.terminalAddress]);
    expect(existsSync(expectedWorktree)).toBe(false);
  });

  test("falls back cleanly to input.cwd when directory is not inside a Git repository", async () => {
    const root = mkdtempSync(join(tmpdir(), "sigo-bot-nongit-test-"));
    tempDirs.push(root);
    const stateDirectory = join(root, "state");
    const plainDir = join(root, "plain");
    mkdirSync(plainDir, { recursive: true });

    const { coreSessions, projection, spawnedCalls } = createFakeCoreSessions();
    const supervisor = createBotRunSupervisor({
      environmentId: "env-nongit",
      stateDirectory,
      coreSessions,
      projection,
      getBots: () => undefined,
    });

    const spawned = await supervisor.spawnRun({
      botId: "bot_2",
      taskId: "task_2",
      taskNumber: 2,
      runId: "run_plain_1",
      title: "Run script",
      agentDriver: "claude-code",
      cwd: plainDir,
    });

    expect(spawned.worktreePath).toBe(plainDir);
    expect(spawnedCalls[0]?.cwd).toBe(plainDir);
  });
});
