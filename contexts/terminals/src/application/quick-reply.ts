import type { CoreSessions } from "@sigo/environment/server";

import {
  sameTerminalReference,
  type ControlHolder,
  type InboxAgent,
  type InboxPreview,
  type InboxReplyResult,
  type InboxRequest,
  type QuickReplyInput,
  type StaleRequest,
  type StaleRequestStatus,
  type TerminalReference,
} from "../contract.ts";
import { readTerminalTail } from "../infrastructure/core-directory.ts";
import { readInbox, type ProjectedInbox } from "../infrastructure/core-inbox.ts";
import type { TerminalControl } from "./terminal-control.ts";

// Two Quick reply endpoints (ADR-0007). Verification always reads core once directly instead of the projection: verifying on open is the sole guarantee.
// A race window remains between verification and send (core has no conditional input yet); the receipt includes the latest state re-read after sending.

/** Number of trailing terminal lines shown in the Quick reply view. */
export const QUICK_REPLY_TAIL_LINES = 12;

export interface QuickReplyContext {
  coreSessions: CoreSessions;
  environmentId: string;
  control: TerminalControl;
}

function agentOf(projected: ProjectedInbox, reference: TerminalReference): InboxAgent | null {
  const entry = projected.inbox.entries.find((candidate) =>
    sameTerminalReference(candidate.reference, reference),
  );
  return entry ? { state: entry.state, title: entry.title, since: entry.since } : null;
}

function staleRequest(
  status: StaleRequestStatus,
  projected: ProjectedInbox,
  request: InboxRequest,
  control: TerminalControl,
): StaleRequest {
  return {
    status,
    agent: agentOf(projected, request.reference),
    handler: control.handlerSince(request.reference, request.blockedAt),
  };
}

async function verify(
  { coreSessions, environmentId, control }: QuickReplyContext,
  request: InboxRequest,
  signal: AbortSignal,
): Promise<{ projected: ProjectedInbox; stale?: StaleRequest } | "core_unavailable"> {
  let projected: ProjectedInbox;
  try {
    projected = await readInbox(coreSessions, environmentId, signal);
  } catch {
    return "core_unavailable";
  }
  const { status } = projected.resolve(request);
  if (status === "core_unavailable") return status;
  if (status === "current") return { projected };
  return { projected, stale: staleRequest(status, projected, request, control) };
}

/** `inbox/preview`: returns trailing terminal lines if the request is still current, or stale details otherwise. */
export async function previewRequest(
  context: QuickReplyContext,
  request: InboxRequest,
  signal: AbortSignal,
): Promise<InboxPreview | "core_unavailable"> {
  const verified = await verify(context, request, signal);
  if (verified === "core_unavailable") return verified;
  if (verified.stale) return verified.stale;
  const tail = await readTerminalTail(
    context.coreSessions,
    context.environmentId,
    request.reference,
    QUICK_REPLY_TAIL_LINES,
    signal,
  ).catch(() => []);
  return { status: "current", tail, agent: agentOf(verified.projected, request.reference) };
}

/**
 * `inbox/reply`: verifies the request is still current, then takes control as `holder` and sends input; sends nothing if stale.
 * Receipt carries the agent state re-read after sending (null if unreadable).
 */
export async function replyToRequest(
  context: QuickReplyContext,
  request: InboxRequest,
  input: QuickReplyInput,
  holder: ControlHolder,
  signal: AbortSignal,
): Promise<InboxReplyResult | "core_unavailable" | "outcome_unknown"> {
  const verified = await verify(context, request, signal);
  if (verified === "core_unavailable") return verified;
  if (verified.stale) return verified.stale;
  const sent = await context.control.reply(request.reference, holder, input, signal);
  if (sent === "unknown") return "outcome_unknown";
  const after = await readInbox(context.coreSessions, context.environmentId, signal).catch(
    () => undefined,
  );
  if (sent === "unavailable") {
    if (!after) return "core_unavailable";
    const { status } = after.resolve(request);
    return status === "core_unavailable" || status === "current"
      ? "core_unavailable"
      : staleRequest(status, after, request, context.control);
  }
  return { status: "sent", agent: after ? agentOf(after, request.reference) : null };
}
