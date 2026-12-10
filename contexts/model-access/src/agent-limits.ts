import { z } from "zod";

import { CLAUDE_LIMITS_DIRECTORY, shellQuote } from "./claude-status-line.ts";
import type { CliSubscriptionKind } from "./contract.ts";

/** Workbench API path that reads one core's Agent limits (ADR-0053). */
export const AGENT_LIMITS_PATH = "/api/agents/limits" as const;

/** Agents with an agent-reported source of Agent limits (ADR-0053). */
export const AGENT_LIMIT_AGENTS: readonly ["claude-code", "codex", "antigravity"] = [
  "claude-code",
  "codex",
  "antigravity",
] as const satisfies readonly CliSubscriptionKind[];
export type AgentLimitAgent = (typeof AGENT_LIMIT_AGENTS)[number];
export const agentLimitAgentSchema: z.ZodType<AgentLimitAgent> = z.enum(AGENT_LIMIT_AGENTS);

export const AGENT_LIMIT_WINDOW_KINDS = ["session", "weekly", "other"] as const;
export type AgentLimitWindowKind = (typeof AGENT_LIMIT_WINDOW_KINDS)[number];

/** One rolling allowance window as the agent reported it. */
export interface AgentLimitWindow {
  readonly kind: AgentLimitWindowKind;
  /** The vendor's pool name when an agent reports several pools (agy); otherwise null. */
  readonly label: string | null;
  /** From 0 to 100. */
  readonly usedPercent: number;
  /** Epoch milliseconds, or null when the agent gave no reset time. */
  readonly resetsAt: number | null;
}

/**
 * What an agent last reported on a machine: nothing yet, a run that reported no limits (for example an API key
 * sign-in), or its windows. `reportedAt` is epoch milliseconds.
 */
export type AgentLimitReading =
  | { readonly state: "none" }
  | { readonly state: "unreported"; readonly reportedAt: number }
  | {
      readonly state: "reported";
      readonly reportedAt: number;
      readonly windows: readonly AgentLimitWindow[];
    };

const agentLimitWindowSchema: z.ZodType<AgentLimitWindow> = z.object({
  kind: z.enum(AGENT_LIMIT_WINDOW_KINDS),
  label: z.string().max(200).nullable(),
  usedPercent: z.number().min(0).max(100),
  resetsAt: z.number().int().nullable(),
});

export const agentLimitReadingSchema: z.ZodType<AgentLimitReading> = z.discriminatedUnion("state", [
  z.object({ state: z.literal("none") }),
  z.object({ state: z.literal("unreported"), reportedAt: z.number().int() }),
  z.object({
    state: z.literal("reported"),
    reportedAt: z.number().int(),
    windows: z.array(agentLimitWindowSchema).max(32),
  }),
]);

export interface AgentLimitsRequest {
  readonly coreId: string;
  /** Defaults to every agent; agy is slow to answer, so a client may ask for it separately. */
  readonly agents?: readonly AgentLimitAgent[] | undefined;
}

export const agentLimitsRequestSchema: z.ZodType<AgentLimitsRequest> = z.object({
  coreId: z.string().min(1).max(256),
  agents: z.array(agentLimitAgentSchema).min(1).max(AGENT_LIMIT_AGENTS.length).optional(),
});

/** Readings for the requested agents; an agent is missing when its source could not be read. */
export type AgentLimitsResponse = Partial<Record<AgentLimitAgent, AgentLimitReading>>;

export const agentLimitsResponseSchema: z.ZodType<AgentLimitsResponse> = z.partialRecord(
  agentLimitAgentSchema,
  agentLimitReadingSchema,
);

const NONE: AgentLimitReading = { state: "none" };
const MARKER = "sigo-agent-limits:";

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function kindForMinutes(minutes: number | null | undefined): AgentLimitWindowKind {
  if (minutes === 300) return "session";
  if (minutes === 10_080) return "weekly";
  return "other";
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const epochSeconds = z.number().finite().positive();

// Claude Code status line input (code.claude.com/docs/en/statusline): only the fields Sigo reads.
const claudeWindowSchema = z
  .object({ used_percentage: z.number().finite(), resets_at: epochSeconds.optional() })
  .optional()
  .catch(undefined);
const claudeInputSchema = z.object({
  rate_limits: z
    .object({ five_hour: claudeWindowSchema, seven_day: claudeWindowSchema })
    .optional(),
  cost: z.object({ total_api_duration_ms: z.number().finite().optional() }).optional(),
});

/** A file Sigo's status line wrote: the epoch-seconds time on the first line, then Claude Code's input. */
function readClaudeFile(text: string): AgentLimitReading | undefined {
  const newline = text.indexOf("\n");
  const seconds = Number(text.slice(0, newline));
  if (newline < 0 || !Number.isSafeInteger(seconds) || seconds <= 0) return undefined;
  const input = claudeInputSchema.safeParse(parseJson(text.slice(newline + 1)));
  if (!input.success) return undefined;
  const reportedAt = seconds * 1000;
  const limits = input.data.rate_limits;
  if (!limits) {
    // Claude Code runs the status line at session start too; only a run after an API response tells limits are absent.
    return (input.data.cost?.total_api_duration_ms ?? 0) > 0
      ? { state: "unreported", reportedAt }
      : undefined;
  }
  const windows: AgentLimitWindow[] = [];
  for (const [kind, window] of [
    ["session", limits.five_hour],
    ["weekly", limits.seven_day],
  ] as const) {
    if (!window) continue;
    windows.push({
      kind,
      label: null,
      usedPercent: clampPercent(window.used_percentage),
      resetsAt: window.resets_at === undefined ? null : Math.round(window.resets_at * 1000),
    });
  }
  return { state: "reported", reportedAt, windows };
}

// Codex rollout `token_count` events (`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl`).
const codexWindowSchema = z
  .object({
    used_percent: z.number().finite(),
    window_minutes: z.number().int().positive().nullish(),
    resets_at: epochSeconds.nullish(),
  })
  .nullish()
  .catch(null);
const codexTokenCountSchema = z.object({
  timestamp: z.iso.datetime(),
  type: z.literal("event_msg"),
  payload: z.object({
    type: z.literal("token_count"),
    rate_limits: z.object({ primary: codexWindowSchema, secondary: codexWindowSchema }).nullish(),
  }),
});

function readCodexLine(line: string): AgentLimitReading {
  const event = codexTokenCountSchema.safeParse(parseJson(line));
  if (!event.success) return NONE;
  const reportedAt = Date.parse(event.data.timestamp);
  const limits = event.data.payload.rate_limits;
  if (!limits) return { state: "unreported", reportedAt };
  const windows = [limits.primary, limits.secondary].flatMap((window) =>
    window
      ? [
          {
            kind: kindForMinutes(window.window_minutes),
            label: null,
            usedPercent: clampPercent(window.used_percent),
            resetsAt: window.resets_at ? Math.round(window.resets_at * 1000) : null,
          },
        ]
      : [],
  );
  return { state: "reported", reportedAt, windows };
}

/**
 * POSIX `sh` script that prints the Claude Code files Sigo's status line saved and the latest Codex `token_count`
 * line, each after a marker line. It reads files only and runs no agent.
 */
export const AGENT_LIMIT_FILES_SCRIPT: string = [
  `m=${MARKER}; d="$HOME/${CLAUDE_LIMITS_DIRECTORY}"`,
  `printf '\\n%sclaude\\n' "$m"; cat "$d/claude-code.json" 2>/dev/null`,
  `printf '\\n%sclaude-unreported\\n' "$m"; cat "$d/claude-code.unreported.json" 2>/dev/null`,
  `printf '\\n%scodex\\n' "$m"`,
  `ls -d "\${CODEX_HOME:-$HOME/.codex}"/sessions/*/*/* 2>/dev/null | sort -r | head -n 2 | while IFS= read -r day; do`,
  `  ls -t "$day" 2>/dev/null | while IFS= read -r name; do`,
  `    case $name in rollout-*.jsonl) ;; *) continue ;; esac`,
  `    line=$(tail -c 2097152 "$day/$name" | grep -F '"type":"token_count"' | tail -n 1)`,
  `    [ -n "$line" ] && { printf '%s\\n' "$line"; exit 3; }`,
  "  done",
  "  [ $? -eq 3 ] && break",
  "done",
  "exit 0",
].join("\n");

function sections(stdout: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const part of stdout.split(`\n${MARKER}`).slice(1)) {
    const newline = part.indexOf("\n");
    found.set(
      newline < 0 ? part : part.slice(0, newline),
      newline < 0 ? "" : part.slice(newline + 1),
    );
  }
  return found;
}

/** Readings from the output of `AGENT_LIMIT_FILES_SCRIPT`. */
export function readAgentLimitFiles(
  stdout: string,
): Pick<Record<AgentLimitAgent, AgentLimitReading>, "claude-code" | "codex"> {
  const found = sections(stdout);
  const claude = [found.get("claude"), found.get("claude-unreported")]
    .flatMap((text) => (text ? [readClaudeFile(text)] : []))
    .filter((reading) => reading !== undefined)
    .toSorted(
      (a, b) => ("reportedAt" in b ? b.reportedAt : 0) - ("reportedAt" in a ? a.reportedAt : 0),
    );
  const codexLine = found
    .get("codex")
    ?.split("\n")
    .find((line) => line.trim());
  return {
    "claude-code": claude[0] ?? NONE,
    codex: codexLine ? readCodexLine(codexLine) : NONE,
  };
}

/**
 * Shell command, for the person's login shell, that prints agy's `/usage` reply on file descriptor 4. It runs nothing
 * when agy is missing or older than 1.1.11, and never lets agy update itself during the query.
 */
export const AGY_USAGE_COMMAND: string = `sh -c ${shellQuote(
  [
    "v=$(agy --version 2>/dev/null); v=${v%% *}",
    "case $v in [0-9]*.[0-9]*.[0-9]*) ;; *) exit 0 ;; esac",
    // Before 1.1.11, agy spends a model turn on `/usage` in print mode (agy changelog).
    "case $v in 0.*|1.0.*|1.1.[0-9]|1.1.10) exit 0 ;; esac",
    "AGY_CLI_DISABLE_AUTO_UPDATE=true exec agy -p /usage --output-format json --print-timeout 20s",
  ].join("\n"),
)} >&4 2>/dev/null`;

const agyBucketSchema = z.object({
  window: z.string().optional(),
  remaining_fraction: z.number().finite(),
  reset_time: z.string().optional(),
  disabled: z.boolean().optional(),
});
const agyUsageSchema = z.object({
  status: z.literal("SUCCESS"),
  num_turns: z.number().optional(),
  conversation_id: z.string().optional(),
  command: z.object({
    name: z.literal("usage"),
    data: z.object({
      groups: z.array(z.object({ name: z.string().max(200), buckets: z.array(z.unknown()) })),
    }),
  }),
});

function agyWindow(label: string, raw: unknown): AgentLimitWindow | undefined {
  const bucket = agyBucketSchema.safeParse(raw);
  // A disabled bucket is unmetered; showing it as unused would invent headroom.
  if (!bucket.success || bucket.data.disabled) return undefined;
  const resetsAt = bucket.data.reset_time ? Date.parse(bucket.data.reset_time) : Number.NaN;
  return {
    kind:
      bucket.data.window === "5h"
        ? "session"
        : bucket.data.window === "weekly"
          ? "weekly"
          : "other",
    label,
    usedPercent: clampPercent(Math.round((1 - bucket.data.remaining_fraction) * 100)),
    // agy sends the Unix epoch when no reset is scheduled.
    resetsAt: resetsAt > 0 ? resetsAt : null,
  };
}

/**
 * The reading in agy's `/usage` reply (log lines around the JSON are ignored), `"model-turn"` when the reply shows a
 * model turn ran, so the caller stops asking, or `undefined` when the output holds no usage reply.
 */
export function readAgyUsage(
  stdout: string,
  now: number,
): AgentLimitReading | "model-turn" | undefined {
  for (const line of stdout.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    const reply = agyUsageSchema.safeParse(parseJson(line));
    if (!reply.success) continue;
    if ((reply.data.num_turns ?? 0) > 0 || reply.data.conversation_id) return "model-turn";
    const windows = reply.data.command.data.groups.flatMap(({ name, buckets }) =>
      buckets.flatMap((bucket) => agyWindow(name, bucket) ?? []),
    );
    return windows.length > 0
      ? { state: "reported", reportedAt: now, windows }
      : { state: "unreported", reportedAt: now };
  }
  return undefined;
}

/** Windows whose reset time has passed show as reset: the vendor gave that time. */
export function withResets(reading: AgentLimitReading, now: number): AgentLimitReading {
  if (reading.state !== "reported") return reading;
  return {
    ...reading,
    windows: reading.windows.map((window) =>
      window.resetsAt !== null && window.resetsAt <= now ? { ...window, usedPercent: 0 } : window,
    ),
  };
}

/** The latest reset time among used-up windows that have not reset yet, if any. */
export function usedUpUntil(reading: AgentLimitReading, now: number): number | undefined {
  if (reading.state !== "reported") return undefined;
  const ends = reading.windows.flatMap((window) =>
    window.usedPercent >= 100 && window.resetsAt !== null && window.resetsAt > now
      ? [window.resetsAt]
      : [],
  );
  return ends.length > 0 ? Math.max(...ends) : undefined;
}

/**
 * A reading that also shows a limit a Bot ran into (ADR-0032 quota error) as a used-up window, unless the agent's own
 * reading already shows one used up. `resetsAt` is null when the agent gave no reset time.
 */
export function withBotExhaustion(
  reading: AgentLimitReading,
  exhaustion: { readonly exhaustedAt: number; readonly resetsAt: number | null },
): AgentLimitReading {
  const windows = reading.state === "reported" ? reading.windows : [];
  if (windows.some((window) => window.usedPercent >= 100)) return reading;
  const reportedAt = "reportedAt" in reading ? reading.reportedAt : 0;
  return {
    state: "reported",
    reportedAt: Math.max(reportedAt, exhaustion.exhaustedAt),
    windows: [
      ...windows,
      { kind: "other", label: null, usedPercent: 100, resetsAt: exhaustion.resetsAt },
    ],
  };
}
