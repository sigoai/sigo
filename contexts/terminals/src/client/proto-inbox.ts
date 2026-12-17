import { InboxService, type DaemonRpcClient } from "@sigo/daemon-protocol";

import type { InboxEntryIdentity, TerminalInbox } from "../inbox.ts";
import type { OperationApproval, OperationApprovalDecision } from "../operation-approval.ts";
import {
  decodeProtoInboxSnapshot,
  decodeProtoOperationApproval,
  encodeProtoInboxEntryIdentity,
  encodeProtoInboxMarkAction,
  encodeProtoOperationApprovalDecision,
  mapInboxRpcError,
  ProtoInboxCoreUnavailableError,
  ProtoInboxRequestUnavailableError,
  type ExtendedInboxMarkAction,
} from "./proto-inbox-codec.ts";

export {
  decodeProtoInboxEntry,
  decodeProtoInboxEvent,
  decodeProtoInboxSnapshot,
  decodeProtoOperationApproval,
  encodeProtoInboxEntryIdentity,
  encodeProtoInboxMarkAction,
  encodeProtoOperationApprovalDecision,
  INBOX_CORE_UNAVAILABLE_DOMAIN_CODE,
  INBOX_REQUEST_UNAVAILABLE_DOMAIN_CODE,
  INBOX_SESSION_ENDED_DOMAIN_CODE,
  ProtoInboxCoreUnavailableError,
  ProtoInboxInvalidRequestError,
  ProtoInboxOutcomeUnknownError,
  ProtoInboxRequestUnavailableError,
  ProtoInboxSessionEndedError,
  ProtoInboxUnauthorizedError,
  type ExtendedInboxMarkAction,
} from "./proto-inbox-codec.ts";
export {
  decodeProtoInboxPreview,
  decodeProtoInboxReplyResult,
  previewProtoInbox,
  replyProtoInbox,
} from "./proto-inbox-quick-reply.ts";
export {
  decodeProtoDisplaySnapshot,
  inboxChannelTopic,
  streamProtoInboxDisplay,
  streamProtoInboxEvents,
  type ProtoInboxDisplayEvent,
  type StreamProtoInboxOptions,
} from "./proto-inbox-topics.ts";

/** Fetch the current decorated Inbox snapshot via `InboxService/GetInbox`. */
export async function getProtoInbox(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<TerminalInbox> {
  try {
    const response = await rpc.unary(
      InboxService.method.getInbox,
      {},
      signal ? { signal, priority: "metadata" } : { priority: "metadata" },
    );
    if (!response.inbox) throw new ProtoInboxCoreUnavailableError();
    return decodeProtoInboxSnapshot(response.inbox);
  } catch (error) {
    mapInboxRpcError(error);
  }
}

/** Record an Inbox mark (read, unread, snooze, mute, unmute, pin, unpin) via `InboxService/MarkInbox`. */
export async function markProtoInbox(
  rpc: DaemonRpcClient,
  entry: InboxEntryIdentity,
  action: ExtendedInboxMarkAction,
  signal?: AbortSignal,
): Promise<{ readonly marked: true }> {
  try {
    await rpc.unary(
      InboxService.method.markInbox,
      {
        action: encodeProtoInboxMarkAction(action),
        entry: encodeProtoInboxEntryIdentity(entry),
      },
      signal ? { signal, priority: "control" } : { priority: "control" },
    );
    return { marked: true };
  } catch (error) {
    mapInboxRpcError(error);
  }
}

/** Approve or decline a pending Operation Approval Request via `InboxService/DecideOperationApproval`. */
export async function decideProtoOperationApproval(
  rpc: DaemonRpcClient,
  requestId: string,
  decision: OperationApprovalDecision,
  signal?: AbortSignal,
): Promise<OperationApproval> {
  try {
    const response = await rpc.unary(
      InboxService.method.decideOperationApproval,
      {
        requestId,
        decision: encodeProtoOperationApprovalDecision(decision),
      },
      signal ? { signal, priority: "control" } : { priority: "control" },
    );
    if (!response.approval) throw new ProtoInboxRequestUnavailableError();
    return decodeProtoOperationApproval(response.approval);
  } catch (error) {
    mapInboxRpcError(error);
  }
}
