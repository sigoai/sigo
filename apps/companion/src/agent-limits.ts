import { targetLoginArgv } from "@sigo/layout/server";
import {
  AGENT_LIMIT_FILES_SCRIPT,
  AGY_USAGE_COMMAND,
  readAgentLimitFiles,
  readAgyUsage,
  usedUpUntil,
  withBotExhaustion,
  withResets,
  type AgentLimitAgent,
  type AgentLimitReading,
  type AgentLimitsResponse,
} from "@sigo/model-access/contract";

/** Runs `argv` on the core whose limits are read; resolves stdout, or undefined when the command failed. */
export type AgentLimitsExec = (
  argv: readonly string[],
  timeoutSeconds: number,
  signal: AbortSignal,
) => Promise<string | undefined>;

/** This environment's ADR-0032 quota windows, which Bots pause on, seen per agent. */
export interface AgentLimitsQuota {
  /** The limit a Bot ran into, if its window is still exhausted; `resetsAt` is null when no reset time is known. */
  exhaustion(
    agent: AgentLimitAgent,
  ): { readonly exhaustedAt: number; readonly resetsAt: number | null } | undefined;
  /** Pause Bots using `agent` until `resetsAt` (epoch ms). */
  report(agent: AgentLimitAgent, resetsAt: number): void;
}

export interface AgentLimitsReadRequest {
  readonly coreId: string;
  /** The core runs on this computer, where Bots run; a Remote machine has its own agent sign-ins. */
  readonly local: boolean;
  readonly agents: readonly AgentLimitAgent[];
  readonly exec: AgentLimitsExec;
  readonly signal: AbortSignal;
}

export interface AgentLimitsReader {
  read(request: AgentLimitsReadRequest): Promise<AgentLimitsResponse>;
}

/** agy answers `/usage` from Google's service, so it is asked on demand and at most this often per core (ADR-0053). */
const AGY_INTERVAL_MS = 5 * 60_000;

interface AgyQuery {
  readonly at: number;
  readonly reading: Promise<AgentLimitReading | undefined>;
  /** agy ran a model turn for `/usage`; never ask it again on this core. */
  stopped?: true;
}

async function readFiles(exec: AgentLimitsExec, signal: AbortSignal) {
  const stdout = await exec(["/bin/sh", "-c", AGENT_LIMIT_FILES_SCRIPT], 10, signal);
  return stdout === undefined ? undefined : readAgentLimitFiles(stdout);
}

/** Reads Agent limits from the files agents write and from agy on demand (ADR-0053), with no background polling. */
export function createAgentLimitsReader(
  options: { readonly now?: () => number; readonly quota?: AgentLimitsQuota | undefined } = {},
): AgentLimitsReader {
  const now = options.now ?? Date.now;
  const agyQueries = new Map<string, AgyQuery>();

  function readAgy(coreId: string, exec: AgentLimitsExec, signal: AbortSignal) {
    const previous = agyQueries.get(coreId);
    if (previous && (previous.stopped || now() - previous.at < AGY_INTERVAL_MS))
      return previous.reading;
    const query: AgyQuery = {
      at: now(),
      reading: exec(targetLoginArgv(AGY_USAGE_COMMAND), 30, signal)
        // A failed or aborted query keeps the previous reading until the next interval.
        .catch(() => undefined)
        .then(async (stdout) => {
          const earlier = await previous?.reading;
          if (stdout === undefined) return earlier;
          const reading = readAgyUsage(stdout, now());
          if (reading === "model-turn") {
            query.stopped = true;
            return earlier ?? { state: "none" };
          }
          return reading ?? earlier ?? { state: "none" };
        }),
    };
    agyQueries.set(coreId, query);
    return query.reading;
  }

  /** One record for the display and Bots (ADR-0053): a used-up reading pauses Bots, a Bot's quota error shows as used up. */
  function withBots(agent: AgentLimitAgent, reading: AgentLimitReading, at: number) {
    const quota = options.quota;
    if (!quota) return reading;
    const until = usedUpUntil(reading, at);
    if (until !== undefined) {
      quota.report(agent, until);
      return reading;
    }
    const exhaustion = quota.exhaustion(agent);
    return exhaustion ? withBotExhaustion(reading, exhaustion) : reading;
  }

  return {
    async read({ coreId, local, agents, exec, signal }) {
      const wanted = new Set(agents);
      const [files, agy] = await Promise.all([
        wanted.has("claude-code") || wanted.has("codex") ? readFiles(exec, signal) : undefined,
        wanted.has("antigravity") ? readAgy(coreId, exec, signal) : undefined,
      ]);
      const raw: AgentLimitsResponse = { ...files, ...(agy && { antigravity: agy }) };
      const at = now();
      const limits: AgentLimitsResponse = {};
      for (const agent of agents) {
        const reading = raw[agent];
        if (!reading) continue;
        const current = withResets(reading, at);
        limits[agent] = local ? withBots(agent, current, at) : current;
      }
      return limits;
    },
  };
}
