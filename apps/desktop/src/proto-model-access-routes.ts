import {
  createDaemonRpcClient,
  INVALID_REQUEST_DOMAIN_CODE,
  isDaemonRpcError,
  StatusCode,
} from "@sigo/daemon-protocol";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import {
  callProtoModelAccessRoute,
  mapProtoModelAccessErrorToHttpReply,
  PROTO_MODEL_ACCESS_PATHS,
} from "@sigo/model-access/proto";

import { MAX_LOCAL_API_BODY_BYTES, parseJsonBody } from "./proto-http-utils.ts";
import type { DesktopUnixDaemonConnection } from "./unix-daemon-connection.ts";

export interface ProtoModelAccessRouteRequest {
  readonly path: string;
  readonly body?: Uint8Array;
  readonly signal: AbortSignal;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Dispatches Local-owner Model Access routes (`/api/models/*`) onto `ModelAccessService` over
 * Desktop's shared Unix domain socket mux (SIGO-848).
 */
export async function dispatchProtoModelAccessRoute(
  unix: DesktopUnixDaemonConnection,
  request: ProtoModelAccessRouteRequest,
): Promise<Response | undefined> {
  const pathname = request.path.split("?", 1)[0] ?? request.path;
  if (!PROTO_MODEL_ACCESS_PATHS.has(pathname)) return undefined;

  if (request.body && request.body.byteLength > MAX_LOCAL_API_BODY_BYTES) {
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  }
  const json = parseJsonBody(request.body);
  if (!json.ok || !isRecord(json.value)) {
    return Response.json({ error: INVALID_REQUEST_DOMAIN_CODE }, { status: 400 });
  }

  try {
    const session = await unix.session(request.signal);
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const result = await callProtoModelAccessRoute(rpc, pathname, json.value, request.signal);
      return Response.json(result, { status: 200 });
    } catch (error) {
      if (isDaemonRpcError(error) && error.status === StatusCode.UNIMPLEMENTED) return undefined;
      const reply = mapProtoModelAccessErrorToHttpReply(error);
      return Response.json(reply.body, { status: reply.status });
    } finally {
      rpc.dispose();
    }
  } catch (error: unknown) {
    if (request.signal.aborted || error instanceof EnvironmentUpdateRequired) throw error;
    if (isDaemonRpcError(error) && error.status === StatusCode.UNIMPLEMENTED) return undefined;
    const reply = mapProtoModelAccessErrorToHttpReply(error);
    return Response.json(reply.body, { status: reply.status });
  }
}
