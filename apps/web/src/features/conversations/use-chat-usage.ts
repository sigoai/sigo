import {
  AGY_BRIDGE_APP,
  ANTIGRAVITY_APP,
  CLAUDE_CODE_APP,
  CODEX_APP,
} from "@sigo/conversations/contract";
import {
  AGENT_LIMITS_PATH,
  agentLimitsResponseSchema,
  type AgentLimitAgent,
  type AgentLimitReading,
} from "@sigo/model-access/contract";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";

import type { ChatUsage } from "../../ui/index.ts";
import {
  environmentKey,
  workbenchProof,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import { agoLabel } from "../workbench/pane-status.ts";
import { useNow } from "../workbench/use-now.ts";

// The usage ring under a pane's Chat composer (decision 0119, ADR-0053): the Agent limits the terminal's agent last
// reported on its computer.

const LIMIT_AGENTS: Readonly<Record<string, AgentLimitAgent>> = {
  [CLAUDE_CODE_APP]: "claude-code",
  [CODEX_APP]: "codex",
  [AGY_BRIDGE_APP]: "antigravity",
  [ANTIGRAVITY_APP]: "antigravity",
};

const WINDOW_NAMES = {
  session: { name: "5-hour limit", short: "5-hour" },
  weekly: { name: "Weekly limit", short: "weekly" },
} as const;

/** `Resets 3:40 PM` today, `Resets Mon 9:00 AM` on another day; `Reset` once the time has passed. */
export function resetsLabel(resetsAt: number, now: number): string {
  if (resetsAt <= now) return "Reset";
  const today = new Date(now).toDateString() === new Date(resetsAt).toDateString();
  // English like the rest of the copy, as the board writes it.
  const time = new Intl.DateTimeFormat("en-US", {
    ...(!today && { weekday: "short" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(resetsAt);
  return `Resets ${time}`;
}

/** A reading worded for the ring and its card; nothing when the agent reported no windows. */
export function chatUsage(
  reading: AgentLimitReading | undefined,
  now: number,
): ChatUsage | undefined {
  if (reading?.state !== "reported" || reading.windows.length === 0) return undefined;
  return {
    updated: `Updated ${agoLabel(reading.reportedAt, now)}`,
    windows: reading.windows.map((window) => {
      const named =
        window.kind === "other"
          ? { name: window.label ?? "Usage limit", short: window.label ?? "limit" }
          : WINDOW_NAMES[window.kind];
      // The vendor gave the reset time, so a window past it has reset (ADR-0053).
      const reset = window.resetsAt !== null && window.resetsAt <= now;
      return {
        ...named,
        usedPercent: reset ? 0 : window.usedPercent,
        ...(window.resetsAt !== null && { resets: resetsLabel(window.resetsAt, now) }),
      };
    }),
  };
}

/**
 * The Agent limits of the terminal's agent on its computer, while its Chat shows. Claude Code and Codex readings are
 * files Host daemon reads, so they are read again each minute; Antigravity's runs `agy`, so only when Chat opens.
 */
export function useChatUsage(
  client: EnvironmentClient,
  coreId: string,
  app: string | null | undefined,
  shown: boolean,
): ChatUsage | undefined {
  const agent = app ? LIMIT_AGENTS[app] : undefined;
  const now = useNow(shown && agent !== undefined);
  const query = useQuery({
    queryKey: queryKeys.environment(environmentKey(client.target), "agent-limits", coreId, agent),
    enabled: shown && agent !== undefined,
    staleTime: 60_000,
    refetchInterval: agent === "antigravity" ? false : 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    networkMode: "always",
    queryFn: async ({ signal }) => {
      if (!agent) throw new Error("No agent limits for this terminal.");
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(40_000)]);
      const { proof, lease } = await workbenchProof(client, "layout-read", deadline);
      const reply = await lease.api
        .post(AGENT_LIMITS_PATH, { json: { ...proof, coreId, agents: [agent] }, signal: deadline })
        .json();
      return agentLimitsResponseSchema.parse(reply)[agent] ?? null;
    },
  });
  // No reading, or a failed read, shows no ring (decision 0119).
  return chatUsage(query.data ?? undefined, now);
}
