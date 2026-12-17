import * as terminals from "@sigo/terminals/client";
import type {
  ScratchSummonReceipt,
  ScratchSummonTarget,
  TerminalReference,
} from "@sigo/terminals/contract";

import type { EnvironmentClient } from "./environment-api.ts";

/** Reruns an exited program: the Environment starts a new terminal and updates the layout pane to display it, returning the new terminal address. */
export function rerunTerminal(
  client: EnvironmentClient,
  reference: TerminalReference,
  signal?: AbortSignal,
): Promise<string> {
  return terminals.rerunTerminal(client.rpc, reference, signal);
}

/** Summon or reuse the per-root Scratch terminal for the focused terminal, File pane, or Space. */
export function summonScratch(
  client: EnvironmentClient,
  targetOrReference: ScratchSummonTarget | TerminalReference,
  signal?: AbortSignal,
): Promise<ScratchSummonReceipt> {
  const target: ScratchSummonTarget =
    "kind" in targetOrReference
      ? targetOrReference
      : { kind: "terminal", reference: targetOrReference };
  return terminals.summonScratch(client.rpc, target, signal);
}

/** Remove an exited Scratch terminal from core (`terminal.kill` + `terminal.rm`). */
export function removeScratch(
  client: EnvironmentClient,
  reference: TerminalReference,
  signal?: AbortSignal,
): Promise<void> {
  return terminals.removeScratch(client.rpc, reference, signal);
}

export function finishedTerminalScreen(
  client: EnvironmentClient,
  reference: TerminalReference,
  signal: AbortSignal,
): Promise<string | null> {
  return terminals.readFinishedScreen(client.rpc, reference, signal);
}
