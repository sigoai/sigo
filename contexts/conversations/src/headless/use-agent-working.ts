import type { AgentState, TerminalReference } from "@sigo/terminals/contract";
import { useEffect } from "react";

import type { ConversationsClient } from "../client.ts";

/**
 * Tells the conversations client whether the terminal's agent works, from its Inbox entry, while this is mounted. An
 * agent that waits on the user is in its turn too: what was sent to it is still queued. While `state` is undefined the
 * Inbox is not there, as after a lost connection, and the last known state stands.
 */
export function useAgentWorking(
  client: ConversationsClient | undefined,
  reference: TerminalReference,
  state: AgentState | null | undefined,
): void {
  const { environmentId, coreId, terminalId } = reference;
  const working = state === "in_progress" || state === "needs_you";
  const known = state !== undefined;
  useEffect(() => {
    if (known) client?.agentWorking({ environmentId, coreId, terminalId }, working);
  }, [client, environmentId, coreId, terminalId, known, working]);
  useEffect(
    () => () => client?.agentWorking({ environmentId, coreId, terminalId }, undefined),
    [client, environmentId, coreId, terminalId],
  );
}
