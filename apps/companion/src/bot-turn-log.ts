import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

import type {
  BotTurnFailureDescription,
  BotTurnFailureInput,
  BotTurnSettledRecord,
  BotTurnStartedRecord,
} from "@sigo/bots/server";
import type { ModelSlotTarget } from "@sigo/model-access/contract";
import { ModelAccessError, type ModelAccessService } from "@sigo/model-access/server";
import type {
  CliTurnReport,
  ModelTurnTimeoutReport,
  SubscriptionCliAdapterKind,
} from "@sigo/pi-brain-adapter";

const MAX_LOG_BYTES = 2 * 1024 * 1024;

const AGENT_NAMES: Readonly<Record<SubscriptionCliAdapterKind, string>> = {
  "claude-agent-sdk": "Claude Code",
  "codex-app-server": "Codex",
  "antigravity-acp": "Antigravity",
};

const AGENT_EXECUTABLES: Readonly<Record<SubscriptionCliAdapterKind, string>> = {
  "claude-agent-sdk": "claude",
  "codex-app-server": "codex",
  "antigravity-acp": "agy",
};

function basename(path: string): string {
  return path.split("/").pop() || path;
}

function describeModelSource(target: ModelSlotTarget | undefined): string {
  if (!target) return "none";
  switch (target.mode) {
    case "subscription_cli":
      return `coding_plan:${target.cliKind ?? target.provider}`;
    case "byok_api":
      return `api_key:${target.provider}`;
    case "custom_https":
      return "custom_endpoint";
    default:
      return target.mode;
  }
}

function describeReport(report: CliTurnReport): BotTurnFailureDescription {
  const agentName = AGENT_NAMES[report.adapter];
  const agentLabel = report.executable
    ? basename(report.executable)
    : AGENT_EXECUTABLES[report.adapter];
  const outputTail = report.stderrTail;
  const base = { agentName, agentLabel, ...(outputTail !== undefined && { outputTail }) };
  switch (report.errorCode) {
    case "quota_exhausted":
      return { ...base, failureCode: "limit_reached", summary: report.message ?? "" };
    case "first_event_timeout":
      return { ...base, failureCode: "first_event_timeout", summary: report.message ?? "" };
    case "idle_timeout":
      return { ...base, failureCode: "idle_timeout", summary: report.message ?? "" };
    default:
      if (report.exitCode !== undefined) {
        const when =
          report.firstEventLatencyMs === undefined ? " before its first reply" : " mid-answer";
        return {
          ...base,
          failureCode: "process_exit",
          summary: `${agentName} exited with code ${report.exitCode}${when}.`,
        };
      }
      return {
        ...base,
        failureCode: "model_error",
        summary: report.message?.trim() || `${agentName} returned no answer.`,
      };
  }
}

export interface BotTurnLog {
  /** `onTurnStarted` for `createBotService`: records the model the turn resolves to. */
  recordTurnStarted(record: BotTurnStartedRecord): void;
  /** Feed every coding plan subprocess report (wired to `superviseCliTurns`). */
  recordCliReport(report: CliTurnReport): void;
  /** Feed every API key or custom endpoint turn Sigo stopped at a deadline. */
  recordModelTimeout(report: ModelTurnTimeoutReport): void;
  /** `describeTurnFailure` for `createBotService`. */
  describeTurnFailure(input: BotTurnFailureInput): BotTurnFailureDescription | undefined;
  /** `onTurnSettled` for `createBotService`: writes one JSON line per turn. */
  recordTurnSettled(record: BotTurnSettledRecord): void;
}

/** What a turn resolved to when it started: the slot target and whether it could run. */
interface TurnResolution {
  readonly target: ModelSlotTarget | undefined;
  /** `ok`, or the code of the typed `ModelAccessError` that kept the turn from running. */
  readonly result: string;
}

/**
 * Structured Bot turn log (ADR-0057): one JSON line per settled turn in
 * `<state>/logs/bot-turns.jsonl` with the model the turn resolved to, executable, exit code,
 * stderr tail, first event latency, and terminal status. Coding plan subprocess reports are keyed
 * by the turn that was running, so an `Error` card only ever shows its own turn's cause.
 */
export function createBotTurnLog(options: {
  readonly stateDirectory: string;
  readonly modelAccess: Pick<ModelAccessService, "getBotModel" | "resolveBotModel">;
}): BotTurnLog {
  /** The newest started, unsettled turn per Bot: the turn a subprocess report belongs to. */
  const runningTurnByBot = new Map<string, string>();
  const reportsByTurn = new Map<string, CliTurnReport>();
  const timeoutsByTurn = new Map<string, ModelTurnTimeoutReport>();
  const resolutionsByTurn = new Map<string, TurnResolution>();
  const logDirectory = join(options.stateDirectory, "logs");
  const logPath = join(logDirectory, "bot-turns.jsonl");

  function resolveTurn(botId: string, slot: BotTurnStartedRecord["modelSlot"]): TurnResolution {
    const selection = options.modelAccess.getBotModel(botId);
    const resolution = options.modelAccess.resolveBotModel({ botId, slot });
    return {
      target: slot === "routineCheap" ? selection?.routineCheap : selection?.brain,
      result: resolution.ok ? "ok" : resolution.error.error.code,
    };
  }

  function appendLine(line: Record<string, unknown>): void {
    try {
      mkdirSync(logDirectory, { recursive: true, mode: 0o700 });
      try {
        if (statSync(logPath).size > MAX_LOG_BYTES) renameSync(logPath, `${logPath}.1`);
      } catch {
        // No log file yet.
      }
      appendFileSync(logPath, `${JSON.stringify(line)}\n`, { mode: 0o600 });
    } catch {
      // The turn log is diagnostic only; a full disk must not break Bot turns.
    }
  }

  return {
    recordTurnStarted(record) {
      runningTurnByBot.set(record.botId, record.turnId);
      resolutionsByTurn.set(record.turnId, resolveTurn(record.botId, record.modelSlot));
    },

    recordCliReport(report) {
      const turnId = runningTurnByBot.get(report.botId);
      if (turnId !== undefined) reportsByTurn.set(turnId, report);
    },

    recordModelTimeout(report) {
      const turnId = runningTurnByBot.get(report.botId);
      if (turnId !== undefined) timeoutsByTurn.set(turnId, report);
    },

    describeTurnFailure(input) {
      const timeout = timeoutsByTurn.get(input.turnId);
      if (timeout) return { failureCode: timeout.errorCode, summary: timeout.message };
      if (input.error instanceof ModelAccessError) {
        const target = resolutionsByTurn.get(input.turnId)?.target;
        const agentName =
          target?.mode === "subscription_cli"
            ? Object.entries(AGENT_NAMES).find(([adapter]) => adapter === target.provider)?.[1]
            : undefined;
        const normalized = input.error.error;
        return {
          failureCode:
            normalized.kind === "quota_exhausted" || normalized.kind === "rate_limited"
              ? "limit_reached"
              : "model_access",
          summary: normalized.detail
            ? `${normalized.message} ${normalized.detail}`
            : normalized.message,
          ...(agentName !== undefined && { agentName }),
        };
      }
      const report = reportsByTurn.get(input.turnId);
      return report?.outcome === "error" ? describeReport(report) : undefined;
    },

    recordTurnSettled(record) {
      const report = reportsByTurn.get(record.turnId);
      // A turn settled without a start record (cut off by a restart) logs the current selection.
      const resolution =
        resolutionsByTurn.get(record.turnId) ?? resolveTurn(record.botId, record.modelSlot);
      reportsByTurn.delete(record.turnId);
      timeoutsByTurn.delete(record.turnId);
      resolutionsByTurn.delete(record.turnId);
      if (runningTurnByBot.get(record.botId) === record.turnId) {
        runningTurnByBot.delete(record.botId);
      }
      appendLine({
        event: "bot_turn",
        at: new Date(record.finishedAt).toISOString(),
        botId: record.botId,
        turnId: record.turnId,
        kind: record.kind,
        modelSlot: record.modelSlot,
        status: record.status,
        durationMs: Math.max(0, record.finishedAt - record.startedAt),
        modelSource: describeModelSource(resolution.target),
        ...(resolution.target !== undefined && { modelId: resolution.target.modelId }),
        resolution: resolution.result,
        ...(record.failure !== undefined && { failureCode: record.failure.failureCode }),
        ...(report !== undefined && {
          adapter: report.adapter,
          ...(report.executable !== undefined && { executable: report.executable }),
          ...(report.exitCode !== undefined && { exitCode: report.exitCode }),
          ...(report.stderrTail !== undefined && { stderrTail: report.stderrTail }),
          ...(report.firstEventLatencyMs !== undefined && {
            firstEventLatencyMs: report.firstEventLatencyMs,
          }),
        }),
      });
    },
  };
}
