import {
  InboxControlHolderKind,
  InboxQuickReplyInputKind,
  InboxRequestStatus,
  InboxService,
  type DaemonRpcClient,
  type InboxAgentSummary,
  type InboxHandlerInfo,
  type InboxQuickReplyInput,
  type PreviewInboxResponse,
  type ReplyInboxResponse,
} from "@sigo/daemon-protocol";

import type { InboxRequest } from "../inbox.ts";
import {
  inboxPreviewSchema,
  inboxReplyResultSchema,
  QUICK_REPLY_KEYS,
  type InboxAgent,
  type InboxHandler,
  type InboxPreview,
  type InboxReplyResult,
  type QuickReplyInput,
  type QuickReplyKey,
  type QuickReplySend,
  type StaleRequestStatus,
} from "../quick-reply.ts";
import { shownTitle } from "../tab-label.ts";
import {
  mapAgentStateFromProto,
  mapInboxRpcError,
  mapPermissionPromptFromProto,
} from "./proto-inbox-codec.ts";

function isQuickReplyKey(value: string): value is QuickReplyKey {
  return (QUICK_REPLY_KEYS as readonly string[]).includes(value);
}

function encodeProtoAgentRequest(request: InboxRequest) {
  return {
    reference: {
      environmentId: request.reference.environmentId,
      coreId: request.reference.coreId,
      terminalId: request.reference.terminalId,
    },
    createdAt: request.createdAt,
    turn: request.turn,
    blockedAt: request.blockedAt,
  };
}

function encodeProtoQuickReplyInput(input: QuickReplySend) {
  if (input.kind === "key") {
    return { kind: InboxQuickReplyInputKind.KEY, value: input.key };
  }
  if (input.kind === "text") {
    return { kind: InboxQuickReplyInputKind.TEXT, value: input.text };
  }
  return { kind: InboxQuickReplyInputKind.KEYS, value: "", keys: [...input.keys] };
}

function decodeProtoAgentSummary(summary: InboxAgentSummary | undefined): InboxAgent | null {
  if (!summary) return null;
  return {
    state: mapAgentStateFromProto(summary.state),
    title: shownTitle(summary.title),
    since: summary.hasSince ? summary.since : null,
  };
}

function decodeProtoQuickReplyInput(
  input: InboxQuickReplyInput | undefined,
): QuickReplyInput | null {
  if (!input) return null;
  if (input.kind === InboxQuickReplyInputKind.KEY && isQuickReplyKey(input.value)) {
    return { kind: "key", key: input.value };
  }
  if (input.kind === InboxQuickReplyInputKind.TEXT) {
    return { kind: "text", text: input.value };
  }
  return null;
}

function decodeProtoHandlerInfo(info: InboxHandlerInfo | undefined): InboxHandler | null {
  if (!info || !info.holder) return null;
  // Only the name of a Bot is shown, just as that of a device.
  const named =
    info.holder.kind === InboxControlHolderKind.DEVICE ||
    info.holder.kind === InboxControlHolderKind.BOT;
  const holder = named
    ? { kind: "device" as const, name: info.holder.hasName ? info.holder.name : null }
    : { kind: "computer" as const };
  return {
    holder,
    at: info.at,
    input: decodeProtoQuickReplyInput(info.input),
  };
}

function decodeStaleStatus(status: InboxRequestStatus): StaleRequestStatus {
  switch (status) {
    case InboxRequestStatus.HANDLED:
      return "handled";
    case InboxRequestStatus.SUPERSEDED:
      return "superseded";
    case InboxRequestStatus.UNVERIFIABLE:
      return "unverifiable";
    default:
      return "terminal_unavailable";
  }
}

export function decodeProtoInboxPreview(response: PreviewInboxResponse): InboxPreview {
  if (response.status === InboxRequestStatus.CURRENT) {
    const permission = mapPermissionPromptFromProto(response.permission);
    return inboxPreviewSchema.parse({
      status: "current",
      tail: [...response.tail],
      agent: decodeProtoAgentSummary(response.agent),
      ...(permission && { permission }),
    });
  }
  return inboxPreviewSchema.parse({
    status: decodeStaleStatus(response.status),
    agent: decodeProtoAgentSummary(response.agent),
    handler: decodeProtoHandlerInfo(response.handler),
  });
}

export function decodeProtoInboxReplyResult(response: ReplyInboxResponse): InboxReplyResult {
  if (response.status === InboxRequestStatus.SENT) {
    return inboxReplyResultSchema.parse({
      status: "sent",
      agent: decodeProtoAgentSummary(response.agent),
    });
  }
  return inboxReplyResultSchema.parse({
    status: decodeStaleStatus(response.status),
    agent: decodeProtoAgentSummary(response.agent),
    handler: decodeProtoHandlerInfo(response.handler),
  });
}

/** Verify a blocked Inbox request and return trailing lines via `InboxService/PreviewInbox`. */
export async function previewProtoInbox(
  rpc: DaemonRpcClient,
  request: InboxRequest,
  signal?: AbortSignal,
): Promise<InboxPreview> {
  try {
    const response = await rpc.unary(
      InboxService.method.previewInbox,
      { request: encodeProtoAgentRequest(request) },
      signal ? { signal, priority: "control" } : { priority: "control" },
    );
    return decodeProtoInboxPreview(response);
  } catch (error) {
    mapInboxRpcError(error);
  }
}

/** Verify a blocked Inbox request and send an allowlisted Quick reply via `InboxService/ReplyInbox`. */
export async function replyProtoInbox(
  rpc: DaemonRpcClient,
  request: InboxRequest,
  input: QuickReplySend,
  signal?: AbortSignal,
): Promise<InboxReplyResult> {
  try {
    const response = await rpc.unary(
      InboxService.method.replyInbox,
      {
        request: encodeProtoAgentRequest(request),
        input: encodeProtoQuickReplyInput(input),
      },
      signal ? { signal, priority: "control" } : { priority: "control" },
    );
    return decodeProtoInboxReplyResult(response);
  } catch (error) {
    mapInboxRpcError(error);
  }
}
