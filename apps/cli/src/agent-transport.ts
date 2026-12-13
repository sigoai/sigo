import { environmentHello } from "@sigo/environment/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import {
  agentCallTimeout,
  type AgentCall,
  type AgentOperation,
  type AgentRecord,
  type CliAgentEntry,
} from "@sigo/host-daemon/cli-agent-contract";
import { NativeAgentUnavailable, requestNativeAgent } from "@sigo/host-daemon/protocol-client";

import cli from "../package.json" with { type: "json" };
import { rejectRemoteComputer, requireRemoteRouting } from "./computers.ts";
import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";
import type { WorkbenchCatalog } from "./workbench-catalog.ts";

export function keyOf(computerId: string, targetId: string, address: string) {
  return JSON.stringify([computerId, targetId, address]);
}

export function entryKey(entry: CliAgentEntry): string {
  const { environmentId, coreId, address } = entry.reference;
  return keyOf(environmentId, coreId, address);
}

export function agentFailure(record: Extract<AgentRecord, { kind: "agent_error" }>): CliFailure {
  switch (record.code) {
    case "core_unavailable":
      return new CliFailure("computer_offline", "The agent's core is unavailable.", "sigo status");
    case "agent_gone":
      return new CliFailure(
        "failed",
        "The selected agent is no longer available.",
        "sigo agent list",
      );
    case "agent_changed":
      return new CliFailure(
        "failed",
        "The selected agent changed before it could be stopped.",
        "sigo agent list",
      );
    case "not_stopped":
      return new CliFailure(
        "failed",
        "The agent did not confirm that its turn stopped.",
        "sigo agent view",
      );
    case "outcome_unknown":
      return new CliFailure(
        "failed",
        "The Computer could not confirm the outcome.",
        "Check the agent before attempting another reply or stop.",
      );
    case "wait_timeout":
      return new CliFailure(
        "wait_timeout",
        "Timed out waiting for the agent to finish.",
        "sigo agent view",
      );
  }
}

function routeAgent(
  { account, computers }: WorkbenchCatalog,
  computerId: string,
  operation: AgentOperation,
): AgentCall {
  const computer = computers.find(({ id }) => id === computerId);
  if (computer?.local) return { scope: "owner", operation };
  if (!computer?.entry || !account)
    throw new CliFailure("sign_in_required", "Sign in to reach another Computer.", "sigo login");
  if (!computer.entry.computer.online)
    throw new CliFailure(
      "computer_offline",
      "The selected Computer is offline.",
      "sigo computer list",
    );
  return { scope: "remote", target: requireRemoteRouting(account, computer.entry), operation };
}

export async function requestAgent(
  context: CliContext,
  catalog: WorkbenchCatalog,
  computerId: string,
  operation: AgentOperation,
  onRecord: (record: Extract<AgentRecord, { kind: "agent" }>) => void = () => undefined,
  cancel?: AbortSignal,
): Promise<Exclude<AgentRecord, { kind: "agent" }>> {
  const call = routeAgent(catalog, computerId, operation);
  const timeout = AbortSignal.timeout(agentCallTimeout(call));
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
  let final: Exclude<AgentRecord, { kind: "agent" }> | undefined;
  try {
    await requestNativeAgent(
      context.stateDirectory,
      environmentHello(context.runtime.release?.version ?? cli.version),
      call,
      signal,
      (record) => {
        if (record.kind === "agent") {
          if (record.entry.reference.environmentId !== computerId)
            throw new Error("Agent response belongs to another Computer.");
          onRecord(record);
          return;
        }
        if (record.kind === "done" && record.entry.reference.environmentId !== computerId)
          throw new Error("Agent response belongs to another Computer.");
        final = record;
        return false;
      },
    );
  } catch (error: unknown) {
    if (error instanceof NativeAgentUnavailable || error instanceof EnvironmentUpdateRequired)
      throw new CliFailure(
        "failed",
        "The local Computer service and this Sigo CLI could not negotiate Agent access.",
        error instanceof EnvironmentUpdateRequired && error.action === "update_client"
          ? "sigo update"
          : "Update Sigo and restart the local Computer service.",
      );
    if (cancel?.aborted) throw new CliFailure("failed", "Agent wait canceled.", "sigo agent view");
  }
  if (!final) {
    if (operation.action === "reply" || operation.action === "stop")
      throw agentFailure({ kind: "agent_error", code: "outcome_unknown" });
    throw new CliFailure(
      "failed",
      "The Agent stream ended before the result arrived.",
      "sigo status",
    );
  }
  if (final.kind === "error" || final.kind === "pending" || final.kind === "approval_required")
    rejectRemoteComputer(final, computerId);
  if (final.kind === "agent_error") throw agentFailure(final);
  return final;
}
