import {
  AgentLimitState,
  AgentLimitWindowKind as ProtoWindowKind,
  WorktreeService,
  type AgentLimitEntry,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";

import {
  AGENT_LIMIT_AGENTS,
  type AgentLimitAgent,
  type AgentLimitReading,
  type AgentLimitsResponse,
  type AgentLimitWindow,
} from "../contract.ts";

/** Reading Antigravity's limits runs its command line tool. */
const DEADLINE_MS = 40_000;

function decodeWindowKind(kind: ProtoWindowKind): AgentLimitWindow["kind"] {
  switch (kind) {
    case ProtoWindowKind.SESSION:
      return "session";
    case ProtoWindowKind.WEEKLY:
      return "weekly";
    default:
      return "other";
  }
}

function decodeReading(entry: AgentLimitEntry): AgentLimitReading {
  switch (entry.state) {
    case AgentLimitState.UNREPORTED:
      return { state: "unreported", reportedAt: entry.reportedAtMs };
    case AgentLimitState.REPORTED:
      return {
        state: "reported",
        reportedAt: entry.reportedAtMs,
        windows: entry.windows.map((window) => ({
          kind: decodeWindowKind(window.kind),
          label: window.label ?? null,
          usedPercent: window.usedPercent,
          resetsAt: window.hasResetsAt ? window.resetsAtMs : null,
        })),
      };
    default:
      return { state: "none" };
  }
}

/** Read what each agent last reported about its limits on the machine running `coreId` (ADR-0053). */
export async function getAgentLimits(
  rpc: DaemonRpcClient,
  { coreId, agents }: { readonly coreId: string; readonly agents: readonly AgentLimitAgent[] },
  signal?: AbortSignal,
): Promise<AgentLimitsResponse> {
  const { entries } = await rpc.unary(
    WorktreeService.method.getAgentLimits,
    { coreId, agents: [...agents] },
    { deadlineMs: DEADLINE_MS, ...(signal && { signal }) },
  );
  const limits: AgentLimitsResponse = {};
  for (const entry of entries) {
    const agent = AGENT_LIMIT_AGENTS.find((known) => known === entry.agent);
    if (agent) limits[agent] = decodeReading(entry);
  }
  return limits;
}
