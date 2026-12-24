import type { AgentState, TerminalReference } from "@sigo/terminals/contract";
import { useEffect } from "react";

import type { ConversationsClient } from "../client.ts";

/**
 * Tells the conversations client whether the terminal's agent works, from its Inbox entry, while this is mounted. An
 * agent that waits on the user is in its turn too: what was sent to it is still queued.
 */
export function useAgentWorking(
  client: ConversationsClient | undefined,
  reference: TerminalReference,
  state: AgentState | null | undefined,
): void {
  const { environmentId, coreId, terminalId } = reference;
  const working = state === "in_progress" || state === "needs_you";
  useEffect(() => {
    const target = { environmentId, coreId, terminalId };
    client?.agentWorking(target, working);
    return () => client?.agentWorking(target, undefined);
  }, [client, environmentId, coreId, terminalId, working]);
}
