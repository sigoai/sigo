import { isDaemonRpcError, StatusCode } from "../../../packages/daemon-protocol/src/index.ts";

/** Status and JSON body that path-style specs assert for one RPC outcome. */
export interface HttpStyleReply {
  readonly status: number;
  readonly body: unknown;
}

const STATUS_REPLIES: ReadonlyMap<StatusCode, readonly [number, string]> = new Map([
  [StatusCode.INVALID_ARGUMENT, [400, "invalid_request"]],
  [StatusCode.UNAUTHENTICATED, [401, "session_required"]],
  [StatusCode.PERMISSION_DENIED, [403, "permission_denied"]],
  [StatusCode.NOT_FOUND, [404, "not_found"]],
  [StatusCode.FAILED_PRECONDITION, [409, "conflict"]],
  [StatusCode.UNAVAILABLE, [503, "service_unavailable"]],
  [StatusCode.DEADLINE_EXCEEDED, [504, "timeout"]],
]);

/** Map a failed RPC to the HTTP-style reply; other errors are rethrown. */
export function rpcErrorReply(error: unknown): HttpStyleReply {
  if (!isDaemonRpcError(error)) throw error;
  const [status, code] = STATUS_REPLIES.get(error.status) ?? [500, "rpc_error"];
  return { status, body: { error: error.domainCode || code } };
}

export function rpcErrorResponse(error: unknown): Response {
  const { status, body } = rpcErrorReply(error);
  return Response.json(body, { status });
}
