import { BotConversationError } from "../../../contexts/bots/src/client.ts";
import {
  BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE,
  BOT_NOT_FOUND_DOMAIN_CODE,
  INVALID_REQUEST_DOMAIN_CODE,
  isDaemonRpcError,
  MODEL_NOT_READY_DOMAIN_CODE,
  RUNTIME_UNAVAILABLE_DOMAIN_CODE,
  StatusCode,
} from "../../../packages/daemon-protocol/src/index.ts";

/** Status and default code of each refusal on the HTTP scale that path-style Bot specs assert. */
const STATUS_REPLY: ReadonlyMap<StatusCode, readonly [number, string]> = new Map([
  [StatusCode.INVALID_ARGUMENT, [400, INVALID_REQUEST_DOMAIN_CODE]],
  [StatusCode.UNAUTHENTICATED, [401, "session_required"]],
  [StatusCode.PERMISSION_DENIED, [403, "permission_denied"]],
  [StatusCode.NOT_FOUND, [404, BOT_NOT_FOUND_DOMAIN_CODE]],
  [StatusCode.FAILED_PRECONDITION, [409, BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE]],
  [StatusCode.UNAVAILABLE, [503, RUNTIME_UNAVAILABLE_DOMAIN_CODE]],
]);

/** Answer a failed Bot call the way path-style specs read it. */
export function botErrorResponse(error: unknown): Response {
  if (error instanceof BotConversationError) {
    if (error.kind === "not_found")
      return Response.json({ error: BOT_NOT_FOUND_DOMAIN_CODE }, { status: 404 });
    if (error.kind === "unsupported_version")
      return Response.json(
        { error: BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE },
        { status: 409 },
      );
    return Response.json({ error: "invalid_response" }, { status: 502 });
  }
  if (!isDaemonRpcError(error))
    return Response.json({ error: RUNTIME_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
  const message = error.rpcMessage;
  if (error.domainCode === MODEL_NOT_READY_DOMAIN_CODE) {
    const readiness = error.details["model_readiness"];
    return Response.json(
      {
        error: MODEL_NOT_READY_DOMAIN_CODE,
        message,
        ...(readiness && { modelReadiness: JSON.parse(readiness) as unknown }),
      },
      { status: 412 },
    );
  }
  const [status, fallback] = STATUS_REPLY.get(error.status) ?? [500, "rpc_error"];
  const code = error.domainCode || fallback;
  const explained =
    [400, 409, 500].includes(status) && code !== BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE;
  return Response.json({ error: code, ...(explained && { message }) }, { status });
}
