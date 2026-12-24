import { EnvironmentRequestUnsent, type DaemonRpcClient } from "@sigo/daemon-protocol";
import {
  previewProtoInbox,
  ProtoInboxControlDeniedError,
  ProtoInboxUnauthorizedError,
  replyProtoInbox,
} from "@sigo/terminals/client";
import type { InboxRequest, QuickReplyKey, StaleRequest } from "@sigo/terminals/contract";

import { RemoteAccessRefused } from "../environment/remote-refusal.ts";

/** Checking and sending are two round trips, and the computer waits for the agent to react. */
const ANSWER_TIMEOUT_MS = 25_000;

const UNREACHED = "Not sent. This computer could not be reached.";
const NO_ACCESS = "Not sent. This computer no longer trusts this browser.";

const STALE = {
  handled: "Not sent. This was already answered somewhere else.",
  superseded: "Not sent. The agent has moved on to something newer.",
  unverifiable: "Not sent. The computer could not confirm that the agent still waits for this.",
  terminal_unavailable: "Not sent. The terminal has ended.",
} satisfies Record<StaleRequest["status"], string>;

function refused(error: unknown): boolean {
  return error instanceof ProtoInboxUnauthorizedError || error instanceof RemoteAccessRefused;
}

/**
 * Checks that the agent still waits for this request, then sends the key. Returns what went wrong in
 * words, or nothing once it is sent. It never sends twice.
 */
export async function sendAnswer(
  rpc: DaemonRpcClient,
  request: InboxRequest,
  key: QuickReplyKey,
  /** Names the live connection; it changes when the computer reconnects. */
  connection: () => symbol | undefined,
): Promise<string | undefined> {
  const token = connection();
  if (!token) return UNREACHED;
  const signal = AbortSignal.timeout(ANSWER_TIMEOUT_MS);
  try {
    const checked = await previewProtoInbox(rpc, request, signal);
    if (checked.status !== "current") return STALE[checked.status];
  } catch (error) {
    return refused(error) ? NO_ACCESS : UNREACHED;
  }
  if (signal.aborted || connection() !== token) return UNREACHED;
  try {
    const result = await replyProtoInbox(rpc, request, { kind: "key", key }, signal);
    return result.status === "sent" ? undefined : STALE[result.status];
  } catch (error) {
    if (error instanceof EnvironmentRequestUnsent) return UNREACHED;
    if (error instanceof ProtoInboxControlDeniedError)
      return "Not sent. This browser may watch this terminal but not type in it.";
    if (refused(error)) return NO_ACCESS;
    return "Could not confirm that the answer arrived. Check the terminal before you answer again.";
  }
}
