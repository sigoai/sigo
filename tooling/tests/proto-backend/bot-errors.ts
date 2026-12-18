import { BotConversationError } from "../../../contexts/bots/src/client.ts";
import {
  DOMAIN_CODES,
  isDaemonRpcError,
  StatusCode,
} from "../../../packages/daemon-protocol/src/index.ts";

/** Status and default code of each refusal on the HTTP scale that path-style Bot specs assert. */
const STATUS_REPLY: ReadonlyMap<StatusCode, readonly [number, string]> = new Map([
  [StatusCode.INVALID_ARGUMENT, [400, DOMAIN_CODES.INVALID_REQUEST]],
  [StatusCode.UNAUTHENTICATED, [401, "session_required"]],
  [StatusCode.PERMISSION_DENIED, [403, "permission_denied"]],
  [StatusCode.NOT_FOUND, [404, DOMAIN_CODES.BOT_NOT_FOUND]],
  [StatusCode.FAILED_PRECONDITION, [409, DOMAIN_CODES.BOT_CONVERSATION_VERSION_MISMATCH]],
  [StatusCode.UNAVAILABLE, [503, DOMAIN_CODES.RUNTIME_UNAVAILABLE]],
]);

/** Answer a failed Bot call the way path-style specs read it. */
export function botErrorResponse(error: unknown): Response {
  if (error instanceof BotConversationError) {
    if (error.kind === "not_found")
      return Response.json({ error: DOMAIN_CODES.BOT_NOT_FOUND }, { status: 404 });
    if (error.kind === "unsupported_version")
      return Response.json(
        { error: DOMAIN_CODES.BOT_CONVERSATION_VERSION_MISMATCH },
        { status: 409 },
      );
    return Response.json({ error: "invalid_response" }, { status: 502 });
  }
  if (!isDaemonRpcError(error))
    return Response.json({ error: DOMAIN_CODES.RUNTIME_UNAVAILABLE }, { status: 503 });
  const message = error.rpcMessage;
  if (error.domainCode === DOMAIN_CODES.MODEL_NOT_READY) {
    const readiness = error.details["model_readiness"];
    return Response.json(
      {
        error: DOMAIN_CODES.MODEL_NOT_READY,
        message,
        ...(readiness && { modelReadiness: JSON.parse(readiness) as unknown }),
      },
      { status: 412 },
    );
  }
  const [status, fallback] = STATUS_REPLY.get(error.status) ?? [500, "rpc_error"];
  const code = error.domainCode || fallback;
  const explained =
    [400, 409, 500].includes(status) && code !== DOMAIN_CODES.BOT_CONVERSATION_VERSION_MISMATCH;
  return Response.json({ error: code, ...(explained && { message }) }, { status });
}
