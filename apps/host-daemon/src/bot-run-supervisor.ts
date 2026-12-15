import { homedir, userInfo } from "node:os";
import { join } from "node:path";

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

import { pressRunKeys, readRunAsked } from "./bot-run-asked.ts";
import { mergeFreshTerminalFact, readTerminalStatus } from "./bot-run-terminal-facts.ts";
import {
  BotWorktreeRegistry,
  removeIsolatedWorktree,
  runTerminalKey,
} from "./bot-run-worktrees.ts";
import { matchRunQuotaExhaustion } from "./model-access-runtime.ts";
import { agentChatHook } from "./workbench-agent-launch.ts";

const CORE_RPC_TIMEOUT_MS = 15_000;
const DURATION_CHECK_INTERVAL_MS = 5_000;

function defaultLoginShell(): string {
  try {
    const { shell } = userInfo();
    if (shell) return shell;
  } catch {
    // Some system environments omit passwd entries; fall back to SHELL or /bin/sh.
  }
  return process.env.SHELL || "/bin/sh";
}

/** Drivers whose runs launch with the hook Chat reads (decision 0141), by the agent's name for it. */
const CHAT_HOOK_AGENTS: Partial<Record<BotAgentDriver, "claude" | "codex">> = {
  "claude-code": "claude",
  codex: "codex",
};

const quote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

function defaultCommandForDriver(
  driver: BotAgentDriver,
  title: string,
  args: readonly string[] = [],
): string {
  const escaped = [...args.map(quote), quote(title)].join(" ");
  switch (driver) {
    case "codex":
      return `codex ${escaped}`;
    case "opencode":
      return `opencode --prompt ${quote(title)}`;
    case "claude-code":
    default:
      return `claude ${escaped}`;
  }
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
  /**
   * Host daemon state folder: Claude Code and Codex runs launch with the hooks Chat reads (ADR-0012, decision 0141),
   * reporting under its `codex-chat` folder, so a Run's prompts carry the agent's own options and keys.
   */
  readonly chatStateDirectory?: string | undefined;
  /** Overrides `~/.claude` (tests). */
  readonly claudeHome?: string | undefined;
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
  const worktrees = new BotWorktreeRegistry(options.stateDirectory);
  const durationIntervalMs = options.durationCheckIntervalMs ?? DURATION_CHECK_INTERVAL_MS;
  const chatReports = options.chatStateDirectory && join(options.chatStateDirectory, "codex-chat");
  const claudeHome = options.claudeHome ?? join(homedir(), ".claude");

  async function cleanupBotWorktrees(botId: string): Promise<void> {
    await worktrees.cleanupBot(botId);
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
    const hookAgent = CHAT_HOOK_AGENTS[input.agentDriver];
    const hook =
      input.command === undefined && chatReports && hookAgent
        ? await agentChatHook(hookAgent, chatReports)
        : undefined;
    const command =
      input.command ?? defaultCommandForDriver(input.agentDriver, input.title, hook?.args);
    const requestedCwd = input.cwd?.trim() || homedir();
    const isolated = input.cwd?.trim()
      ? await worktrees.prepare({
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
      ...hook?.labels,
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
      worktrees.track(runTerminalKey(core.coreId, address), isolated.entry);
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

  const sendRunKeys = (input: Parameters<typeof pressRunKeys>[1]) =>
    pressRunKeys(options.coreSessions, input, AbortSignal.timeout(CORE_RPC_TIMEOUT_MS));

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
      await worktrees.release(runTerminalKey(terminal.coreId, terminal.address));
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
      // Already handled: its conversation is not read again on every delta while it waits.
      if (run.lastPromptKey === promptKey) return;
      const sources = { coreSessions: options.coreSessions, claudeHome, codexReports: chatReports };
      const blocked = {
        message: status.msg?.trim() || undefined,
        title: promptText,
        at: status.statusMs,
      };
      const asked = await readRunAsked(sources, coreId, address, blocked, signal);
      if (signal.aborted) return;
      await bots.handleRunInterruption({
        runId: run.id,
        // The agent's own question leads; the status or terminal lines after it keep what guardrails match.
        promptText:
          asked && !promptText.includes(asked.question)
            ? `${asked.question}\n${promptText}`
            : promptText,
        promptKey,
        ...(asked && { asked: asked.asked }),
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
    sendRunKeys,
    stopRun,
    readRunTail,
    start,
    cleanupBotWorktrees,
  };
}
