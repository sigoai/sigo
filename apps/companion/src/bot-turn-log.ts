import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

import type {
  BotTurnFailureDescription,
  BotTurnFailureInput,
  BotTurnSettledRecord,
} from "@sigo/bots/server";
import type { ModelSlotTarget } from "@sigo/model-access/contract";
import { ModelAccessError, type ModelAccessService } from "@sigo/model-access/server";
import type { CliTurnReport, SubscriptionCliAdapterKind } from "@sigo/pi-brain-adapter";

const MAX_LOG_BYTES = 2 * 1024 * 1024;
/** A subprocess report older than this is not about the turn that just ended. */
const REPORT_FRESHNESS_MS = 60_000;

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
  /** Feed every coding plan subprocess report (wired to `superviseCliTurns`). */
  recordCliReport(report: CliTurnReport): void;
  /** `describeTurnFailure` for `createBotService`. */
  describeTurnFailure(input: BotTurnFailureInput): BotTurnFailureDescription | undefined;
  /** `onTurnSettled` for `createBotService`: writes one JSON line per turn. */
  recordTurnSettled(record: BotTurnSettledRecord): void;
}

/**
 * Structured Bot turn log (ADR-0057): one JSON line per settled turn in
 * `<state>/logs/bot-turns.jsonl` with model source, executable, exit code, stderr tail,
 * first event latency, and terminal status. Also turns subprocess reports into plain-words
 * `Error` card causes.
 */
export function createBotTurnLog(options: {
  readonly stateDirectory: string;
  readonly modelAccess: ModelAccessService;
  readonly now?: () => number;
}): BotTurnLog {
  const now = options.now ?? (() => Date.now());
  const lastReports = new Map<string, CliTurnReport>();
  const logDirectory = join(options.stateDirectory, "logs");
  const logPath = join(logDirectory, "bot-turns.jsonl");

  function freshReport(botId: string, since: number): CliTurnReport | undefined {
    const report = lastReports.get(botId);
    if (!report || report.finishedAt < since || now() - report.finishedAt > REPORT_FRESHNESS_MS) {
      return undefined;
    }
    return report;
  }

  function brainTarget(botId: string): ModelSlotTarget | undefined {
    const store = options.modelAccess.store;
    return (store.getSlots(botId) ?? store.getSlots("environment"))?.brain;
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
    recordCliReport(report) {
      lastReports.set(report.botId, report);
    },

    describeTurnFailure(input) {
      if (input.error instanceof ModelAccessError) {
        const target = brainTarget(input.botId);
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
      const report = freshReport(input.botId, 0);
      return report?.outcome === "error" ? describeReport(report) : undefined;
    },

    recordTurnSettled(record) {
      const report = freshReport(record.botId, record.startedAt);
      const target = brainTarget(record.botId);
      appendLine({
        event: "bot_turn",
        at: new Date(record.finishedAt).toISOString(),
        botId: record.botId,
        turnId: record.turnId,
        kind: record.kind,
        status: record.status,
        durationMs: Math.max(0, record.finishedAt - record.startedAt),
        modelSource: describeModelSource(target),
        ...(target !== undefined && { modelId: target.modelId }),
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
