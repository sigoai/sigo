import {
  createDaemonRpcClient,
  isDaemonRpcError,
  StatusCode,
  TerminalService,
} from "@sigo/daemon-protocol";
import type { Session } from "@sigo/secure-channel";
import {
  decideProtoOperationApproval,
  getProtoInbox,
  markProtoInbox,
  previewProtoInbox,
  ProtoInboxCoreUnavailableError,
  ProtoInboxInvalidRequestError,
  ProtoInboxOutcomeUnknownError,
  ProtoInboxRequestUnavailableError,
  ProtoInboxSessionEndedError,
  ProtoInboxUnauthorizedError,
  replyProtoInbox,
} from "@sigo/terminals/client";
import {
  extendedInboxMarkRequestSchema,
  inboxPreviewRequestSchema,
  inboxReplyRequestSchema,
  OPERATION_APPROVAL_PATH,
  operationApprovalDecisionSchema,
} from "@sigo/terminals/contract";
import { z } from "zod";

interface JsonReply {
  readonly status: number;
  readonly body: unknown;
}

const markBody = z.object({ mark: extendedInboxMarkRequestSchema });
const approvalBody = z.object({ approval: operationApprovalDecisionSchema });

function inboxFailure(error: unknown): JsonReply {
  if (error instanceof ProtoInboxOutcomeUnknownError)
    return { status: 504, body: { error: "outcome_unknown", outcomeUnknown: true } };
  if (error instanceof ProtoInboxSessionEndedError)
    return { status: 410, body: { error: "session_ended" } };
  if (error instanceof ProtoInboxRequestUnavailableError)
    return { status: 404, body: { error: "request_unavailable" } };
  if (error instanceof ProtoInboxCoreUnavailableError)
    return { status: 503, body: { error: "core_unavailable" } };
  if (error instanceof ProtoInboxInvalidRequestError || error instanceof z.ZodError)
    return { status: 400, body: { error: "invalid_request" } };
  if (error instanceof ProtoInboxUnauthorizedError)
    return { status: 401, body: { error: "session_required" } };
  throw error;
}

function terminalsFailure(error: unknown): JsonReply {
  if (!isDaemonRpcError(error)) throw error;
  const body = { error: error.domainCode };
  if (error.status === StatusCode.UNAUTHENTICATED) return { status: 401, body };
  if (error.status === StatusCode.PERMISSION_DENIED) return { status: 403, body };
  return { status: error.status === StatusCode.UNAVAILABLE ? 503 : 500, body };
}

/**
 * Answers the JSON routes that Mobile still posts for terminals and the Inbox with typed RPCs.
 * Removed by SIGO-994, when Mobile calls the context clients directly.
 */
export async function callMobileJsonRoute(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<JsonReply | undefined> {
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    switch (path) {
      case "/api/terminals": {
        const catalog = await rpc.unary(
          TerminalService.method.listCatalog,
          {},
          { deadlineMs: 15_000, ...(signal && { signal }) },
        );
        return {
          status: 200,
          body: {
            environmentId: catalog.environmentId,
            name: catalog.name,
            cores: catalog.targets.map((target) => ({
              coreId: target.id,
              name: target.name,
              terminals: target.terminals.map((terminal) => ({
                address: terminal.address,
                name: terminal.name || null,
                title: terminal.title,
                state:
                  terminal.state === "finished" || terminal.state === "exited"
                    ? "finished"
                    : "live",
              })),
            })),
          },
        };
      }
      case "/api/inbox":
        return { status: 200, body: await getProtoInbox(rpc, signal) };
      case "/api/inbox/preview": {
        const { request } = inboxPreviewRequestSchema.parse(body);
        return { status: 200, body: await previewProtoInbox(rpc, request, signal) };
      }
      case "/api/inbox/reply": {
        const { request, input } = inboxReplyRequestSchema.parse(body);
        return { status: 200, body: await replyProtoInbox(rpc, request, input, signal) };
      }
      case "/api/inbox/mark": {
        const { mark } = markBody.parse(body);
        return { status: 200, body: await markProtoInbox(rpc, mark.entry, mark.action, signal) };
      }
      case OPERATION_APPROVAL_PATH: {
        const { approval } = approvalBody.parse(body);
        return {
          status: 200,
          body: await decideProtoOperationApproval(
            rpc,
            approval.requestId,
            approval.decision,
            signal,
          ),
        };
      }
      default:
        return undefined;
    }
  } catch (error) {
    return path === "/api/terminals" ? terminalsFailure(error) : inboxFailure(error);
  } finally {
    rpc.dispose();
  }
}
