import { execFile } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";

import type { BotAgentDriver, BotTerminalRef } from "@sigo/bots/contract";
import type {
  BotRunPort,
  BotService,
  SpawnBotRunInput,
  SpawnBotRunResult,
} from "@sigo/bots/server";
import type {
  CoreRawTerminal,
  CoreSessions,
  EnvironmentProjection,
  EnvironmentTerminalDelta,
} from "@sigo/environment/server";
import type { RunSkillMountResult } from "@sigo/skills/server";
import { BOT_OWNED_TERMINAL_LABEL, HERDR_SEEN_LABEL } from "@sigo/terminals/contract";
import { readTerminalTail } from "@sigo/terminals/server";
import { z } from "zod";

import { matchRunQuotaExhaustion } from "./model-access-runtime.ts";

const freshTerminalFactSchema = z
  .object({
    state: z.enum(["live", "finished"]).optional(),
    exit_code: z.number().nullable().optional(),
    status: z
      .object({
        state: z.string().nullable().optional(),
        msg: z.string().nullable().optional(),
        turn: z.number().nullable().optional(),
        status_ms: z.number().nullable().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

function mergeFreshTerminalFact(base: CoreRawTerminal, fresh: unknown): CoreRawTerminal {
  const parsed = freshTerminalFactSchema.safeParse(fresh);
  if (!parsed.success) return base;
  const rawStatus = parsed.data.status;
  const normalizedStatus =
    rawStatus === undefined
      ? undefined
      : rawStatus === null
        ? null
        : {
            ...rawStatus,
            ...(typeof rawStatus.state === "string"
              ? { state: rawStatus.state }
              : { state: undefined }),
            ...(typeof rawStatus.msg === "string" ? { msg: rawStatus.msg } : { msg: undefined }),
            ...(typeof rawStatus.turn === "number"
              ? { turn: rawStatus.turn }
              : { turn: undefined }),
            ...(typeof rawStatus.status_ms === "number"
              ? { status_ms: rawStatus.status_ms }
              : { status_ms: undefined }),
          };
  return {
    ...base,
    ...(parsed.data.state !== undefined && { state: parsed.data.state }),
    ...(parsed.data.exit_code !== undefined && { exit_code: parsed.data.exit_code }),
    ...(normalizedStatus !== undefined && { status: normalizedStatus }),
  };
}

const execFileAsync = promisify(execFile);
const CORE_RPC_TIMEOUT_MS = 15_000;
const DURATION_CHECK_INTERVAL_MS = 5_000;
const GIT_WORKTREE_TIMEOUT_MS = 15_000;

interface ActiveWorktreeEntry {
  readonly botId: string;
  readonly runId: string;
  readonly repoRoot: string;
  readonly worktreePath: string;
}

function sanitizePathSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) || "run";
}

async function runGitCommand(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
    timeout: GIT_WORKTREE_TIMEOUT_MS,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return stdout.trim();
}

async function prepareIsolatedWorktree(input: {
  readonly stateDirectory: string;
  readonly botId: string;
  readonly runId: string;
  readonly cwd: string;
  readonly branch?: string | undefined;
}): Promise<{
  readonly runCwd: string;
  readonly entry?: ActiveWorktreeEntry | undefined;
}> {
  let repoRoot: string;
  try {
    repoRoot = await runGitCommand(input.cwd, ["rev-parse", "--show-toplevel"]);
    if (!repoRoot) return { runCwd: input.cwd };
    await runGitCommand(repoRoot, ["rev-parse", "--verify", "HEAD"]);
  } catch {
    // Not inside a git repository or unborn repository without commits: fall back cleanly to `input.cwd`.
    return { runCwd: input.cwd };
  }

  const worktreePath = join(
    input.stateDirectory,
    "bot-worktrees",
    sanitizePathSegment(input.botId),
    sanitizePathSegment(input.runId),
  );
  mkdirSync(dirname(worktreePath), { recursive: true, mode: 0o700 });

  let ref = "HEAD";
  if (input.branch?.trim()) {
    try {
      await runGitCommand(repoRoot, ["rev-parse", "--verify", input.branch.trim()]);
      ref = input.branch.trim();
    } catch {
      ref = "HEAD";
    }
  }

  try {
    await runGitCommand(repoRoot, ["worktree", "add", "--detach", worktreePath, ref]);
  } catch {
    rmSync(worktreePath, { recursive: true, force: true });
    return { runCwd: input.cwd };
  }

  const relSubdir = relative(resolve(repoRoot), resolve(input.cwd));
  const runCwd =
    relSubdir && !relSubdir.startsWith("..") ? join(worktreePath, relSubdir) : worktreePath;
  return {
    runCwd,
    entry: {
      botId: input.botId,
      runId: input.runId,
      repoRoot,
      worktreePath,
    },
  };
}

async function removeIsolatedWorktree(entry: ActiveWorktreeEntry): Promise<void> {
  try {
    await runGitCommand(entry.repoRoot, ["worktree", "remove", "--force", entry.worktreePath]);
  } catch {
    // Worktree may already have been pruned or repo moved; remove directory best-effort below.
  }
  rmSync(entry.worktreePath, { recursive: true, force: true });
}

function defaultLoginShell(): string {
  try {
    const { shell } = userInfo();
    if (shell) return shell;
  } catch {
    // Some system environments omit passwd entries; fall back to SHELL or /bin/sh.
  }
  return process.env.SHELL || "/bin/sh";
}

function defaultCommandForDriver(driver: BotAgentDriver, title: string): string {
  const escaped = title.replaceAll("'", "'\\''");
  switch (driver) {
    case "codex":
      return `codex '${escaped}'`;
    case "opencode":
      return `opencode --prompt '${escaped}'`;
    case "claude-code":
    default:
      return `claude '${escaped}'`;
  }
}

function readTerminalStatus(raw: CoreRawTerminal): {
  readonly state: string | undefined;
  readonly msg: string | undefined;
  readonly turn: number;
  readonly statusMs: number | undefined;
} {
  const rec = raw as Record<string, unknown>;
  const status =
    typeof raw.status === "object" && raw.status !== null
      ? (raw.status as Record<string, unknown>)
      : undefined;
  const state = typeof status?.["state"] === "string" ? status["state"] : undefined;
  const msg = typeof status?.["msg"] === "string" ? status["msg"] : undefined;
  const turn = typeof rec["turn"] === "number" ? rec["turn"] : 0;
  const statusMs = typeof rec["status_ms"] === "number" ? rec["status_ms"] : undefined;
  return { state, msg, turn, statusMs };
}

export interface BotRunSupervisorOptions {
  readonly environmentId: string;
  readonly stateDirectory?: string | undefined;
  readonly coreSessions: CoreSessions;
  readonly projection: EnvironmentProjection;
  readonly getBots: () => BotService | undefined;
  readonly mountSkillsForRun?: (input: {
    readonly botId: string;
    readonly runId: string;
    readonly checkoutRoot?: string | undefined;
  }) => RunSkillMountResult;
  readonly onRunQuotaExhausted?: (event: {
    readonly botId: string;
    readonly taskId: string;
    readonly runId: string;
    readonly subscriptionKey: string;
    readonly reason: string;
    readonly resetsAt?: number | undefined;
  }) => void | Promise<void>;
  readonly durationCheckIntervalMs?: number | undefined;
}

/**
 * Host daemon-side `BotRunPort` & `herdr-core` Run supervisor (ADR-0030, ADR-0032):
 * - Spawns Bot-managed coding terminals tagged with `sigo.bot` (excluded from default Spaces and raw terminal Inbox).
 * - Intercepts OSC 7501 `Needs you` (`blocked`) and error/exit transitions before surfacing to the user.
 * - Routes DelegatedAnswer / DecisionCard replies and quoted replies back to the live PTY.
 * - Periodically checks active runs against the `max_run_duration` guardrail.
 */
export interface BotRunSupervisor extends BotRunPort {
  start(signal: AbortSignal): Promise<void>;
  /** Remove any isolated Git worktrees created for a Bot (invoked on Bot deletion). */
  cleanupBotWorktrees(botId: string): Promise<void>;
}

export function createBotRunSupervisor(options: BotRunSupervisorOptions): BotRunSupervisor {
  // Serialize terminal event handling per `(coreId, address)` so concurrent deltas
  // for the same blocked prompt never double-answer or race `lastPromptKey`.
  const terminalQueues = new Map<string, Promise<void>>();
  const worktreesByTerminal = new Map<string, ActiveWorktreeEntry>();
  const worktreesByBot = new Map<string, Set<ActiveWorktreeEntry>>();
  const durationIntervalMs = options.durationCheckIntervalMs ?? DURATION_CHECK_INTERVAL_MS;

  function trackWorktree(terminalKey: string, entry: ActiveWorktreeEntry): void {
    worktreesByTerminal.set(terminalKey, entry);
    let set = worktreesByBot.get(entry.botId);
    if (!set) {
      set = new Set();
      worktreesByBot.set(entry.botId, set);
    }
    set.add(entry);
  }

  async function releaseTerminalWorktree(terminalKey: string): Promise<void> {
    const entry = worktreesByTerminal.get(terminalKey);
    if (!entry) return;
    worktreesByTerminal.delete(terminalKey);
    worktreesByBot.get(entry.botId)?.delete(entry);
    await removeIsolatedWorktree(entry);
  }

  async function cleanupBotWorktrees(botId: string): Promise<void> {
    const entries = worktreesByBot.get(botId);
    if (entries) {
      worktreesByBot.delete(botId);
      for (const [key, entry] of worktreesByTerminal) {
        if (entry.botId === botId) worktreesByTerminal.delete(key);
      }
      await Promise.allSettled([...entries].map((entry) => removeIsolatedWorktree(entry)));
    }
    if (options.stateDirectory) {
      rmSync(join(options.stateDirectory, "bot-worktrees", sanitizePathSegment(botId)), {
        recursive: true,
        force: true,
      });
    }
  }

  async function pickLocalCore(signal: AbortSignal) {
    const cores = await options.coreSessions.list(signal, { refresh: true });
    const local = cores.find((core) => !core.machine) ?? cores[0];
    if (!local) throw new Error("No reachable herdr-core available for Bot task execution.");
    return local;
  }

  async function spawnRun(input: SpawnBotRunInput): Promise<SpawnBotRunResult> {
    const signal = AbortSignal.timeout(CORE_RPC_TIMEOUT_MS);
    const core = await pickLocalCore(signal);
    const shell = defaultLoginShell();
    const command = input.command ?? defaultCommandForDriver(input.agentDriver, input.title);
    const requestedCwd = input.cwd?.trim() || homedir();
    const isolated =
      options.stateDirectory && input.cwd?.trim()
        ? await prepareIsolatedWorktree({
            stateDirectory: options.stateDirectory,
            botId: input.botId,
            runId: input.runId,
            cwd: requestedCwd,
            branch: input.branch,
          })
        : { runCwd: requestedCwd };
    const cwd = isolated.runCwd;
    const skillMount = options.mountSkillsForRun?.({
      botId: input.botId,
      runId: input.runId,
      checkoutRoot: cwd,
    });
    const shellCommand = skillMount
      ? `export SIGO_SKILLS_DIR='${skillMount.mountDir.replaceAll("'", "'\\''")}'; ${command}`
      : command;
    const terminalName = `#${input.taskNumber} ${input.title}`.slice(0, 100);
    const labels: Record<string, string> = {
      [BOT_OWNED_TERMINAL_LABEL]: input.botId,
      "sigo.bot_task": input.taskId,
      "sigo.bot_run": input.runId,
      "sigo.bot_hidden": "1",
      [HERDR_SEEN_LABEL]: "0",
      "sigo.name": terminalName,
      ...(skillMount && {
        "sigo.bot_skills_dir": skillMount.mountDir,
        "sigo.bot_skills_count": String(skillMount.mountedSkills.length),
      }),
    };

    let address: string;
    try {
      address = await core.run(
        {
          argv: [shell, "-l", "-c", shellCommand],
          cwd,
          name: null,
          labels,
          keep: true,
        },
        signal,
      );
    } catch (error) {
      if (isolated.entry) {
        await removeIsolatedWorktree(isolated.entry);
      }
      throw error;
    }

    if (isolated.entry) {
      trackWorktree(`${core.coreId}\u0000${address}`, isolated.entry);
    }

    return {
      coreId: core.coreId,
      terminalAddress: address,
      worktreePath: isolated.entry?.worktreePath ?? cwd,
      ...(input.branch !== undefined && { branch: input.branch }),
      command,
    };
  }

  async function sendRunInput(input: {
    readonly terminal: BotTerminalRef;
    readonly text: string;
    readonly pressEnter?: boolean | undefined;
  }): Promise<{ readonly sent: boolean; readonly reason?: string | undefined }> {
    const signal = AbortSignal.timeout(CORE_RPC_TIMEOUT_MS);
    try {
      const core = await options.coreSessions.find(input.terminal.coreId, signal);
      if (!core) return { sent: false, reason: "core_unavailable" };
      // `terminal.send` in herdr-core delivers the line with Enter automatically.
      await core.input(input.terminal.address, { text: input.text }, signal);
      return { sent: true };
    } catch {
      return { sent: false, reason: "send_failed" };
    }
  }

  async function stopRun(terminal: BotTerminalRef): Promise<void> {
    const signal = AbortSignal.timeout(CORE_RPC_TIMEOUT_MS);
    try {
      const core = await options.coreSessions.find(terminal.coreId, signal);
      if (core) {
        await core.kill(terminal.address, signal);
      }
    } catch {
      // Terminal may already have exited before cancellation.
    } finally {
      await releaseTerminalWorktree(`${terminal.coreId}\u0000${terminal.address}`);
    }
  }

  async function readRunTail(terminal: BotTerminalRef, lines = 20): Promise<readonly string[]> {
    const signal = AbortSignal.timeout(CORE_RPC_TIMEOUT_MS);
    try {
      return await readTerminalTail(
        options.coreSessions,
        options.environmentId,
        {
          environmentId: options.environmentId,
          coreId: terminal.coreId,
          address: terminal.address,
        },
        lines,
        signal,
      );
    } catch {
      return [];
    }
  }

  async function processTerminalFactNow(
    coreId: string,
    address: string,
    raw: CoreRawTerminal,
    signal: AbortSignal,
    forceRead = false,
  ): Promise<void> {
    if (signal.aborted) return;
    const bots = options.getBots();
    if (!bots) return;
    const run = bots.taskStore.findRunByTerminal(coreId, address);
    if (
      !run ||
      run.status === "succeeded" ||
      run.status === "failed" ||
      run.status === "canceled"
    ) {
      return;
    }

    let fact: CoreRawTerminal = raw;
    if (forceRead) {
      try {
        const fresh = await options.projection.readTerminal(coreId, address, signal);
        fact = mergeFreshTerminalFact(fact, fresh);
      } catch {
        // Fall back to the delta fact if terminal.get fails transiently.
      }
    }
    if (signal.aborted) return;

    const status = readTerminalStatus(fact);
    if (fact.state === "finished") {
      if (fact.exit_code === 0) {
        await bots.handleRunSucceeded(run.id);
      } else {
        const reason =
          typeof fact.exit_code === "number"
            ? `Task process exited with code ${fact.exit_code}`
            : "Task process exited unexpectedly";
        await bots.handleRunFailure({ runId: run.id, reason });
      }
      return;
    }

    if (status.state === "blocked") {
      let promptText = status.msg?.trim() ?? "";
      if (!promptText) {
        const tail = await readRunTail(
          { environmentId: options.environmentId, coreId, address },
          8,
        );
        if (signal.aborted) return;
        promptText = tail
          .filter((line) => line.trim().length > 0)
          .slice(-3)
          .join("\n")
          .trim();
      }
      if (!promptText) {
        promptText = "Waiting for confirmation to continue.";
      }
      // Authoritative prompt key from `terminal.get`'s `status_ms` + prompt text so identical blocked prompts never double-answer.
      const promptKey = `${status.statusMs ?? 0}:${promptText.slice(0, 160)}`;
      await bots.handleRunInterruption({
        runId: run.id,
        promptText,
        promptKey,
      });
    } else if (status.state === "error") {
      const reason = status.msg?.trim() || "Coding agent reported an error";
      const bot = bots.getBot(run.botId)?.bot;
      const quotaHit = matchRunQuotaExhaustion(reason, bot?.agentDriver ?? "claude-code");
      if (quotaHit && options.onRunQuotaExhausted) {
        await options.onRunQuotaExhausted({
          botId: run.botId,
          taskId: run.taskId,
          runId: run.id,
          subscriptionKey: quotaHit.subscriptionKey,
          reason,
          ...(quotaHit.resetsAt !== undefined && { resetsAt: quotaHit.resetsAt }),
        });
        return;
      }
      await bots.handleRunFailure({
        runId: run.id,
        reason,
      });
    }
  }

  function processTerminalFact(
    coreId: string,
    address: string,
    raw: CoreRawTerminal,
    signal: AbortSignal,
    forceRead = false,
  ): void {
    const key = `${coreId}\u0000${address}`;
    const prev = terminalQueues.get(key) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(() => processTerminalFactNow(coreId, address, raw, signal, forceRead))
      .catch((error: unknown) => {
        if (signal.aborted) return;
        throw error;
      });
    terminalQueues.set(key, next);
    void next.finally(() => {
      if (terminalQueues.get(key) === next) {
        terminalQueues.delete(key);
      }
    });
  }

  function handleDelta(delta: EnvironmentTerminalDelta, signal: AbortSignal): void {
    if (delta.removed || signal.aborted) return;
    if (delta.origin === "event") {
      if (
        delta.eventType !== "status" &&
        delta.eventType !== "finished" &&
        delta.eventType !== "exited"
      ) {
        return;
      }
      if (delta.changedAddress) {
        const raw = delta.terminals.get(delta.changedAddress);
        if (raw) {
          processTerminalFact(delta.coreId, delta.changedAddress, raw, signal, true);
        }
      }
      return;
    }
    for (const [address, raw] of delta.terminals) {
      processTerminalFact(delta.coreId, address, raw, signal, true);
    }
  }

  async function start(signal: AbortSignal): Promise<void> {
    const unsubscribe = options.projection.subscribeDeltas((delta) => {
      handleDelta(delta, signal);
    });
    for (const existing of options.projection.currentDeltas()) {
      handleDelta(existing, signal);
    }
    const timer = setInterval(() => {
      if (signal.aborted) return;
      void options.getBots()?.checkActiveRunDurations();
    }, durationIntervalMs);

    try {
      await new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
    } finally {
      clearInterval(timer);
      unsubscribe();
      await Promise.allSettled(terminalQueues.values());
    }
  }

  return {
    spawnRun,
    sendRunInput,
    stopRun,
    readRunTail,
    start,
    cleanupBotWorktrees,
  };
}
