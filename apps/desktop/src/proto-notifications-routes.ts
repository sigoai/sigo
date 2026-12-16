import { isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import {
  callProtoNotificationsChannelRoute,
  isProtoNotificationsPath,
} from "@sigo/notifications/proto";

import { MAX_LOCAL_API_BODY_BYTES, parseJsonBody } from "./proto-http-utils.ts";
import type { DesktopUnixDaemonConnection } from "./unix-daemon-connection.ts";

export interface ProtoNotificationsRouteRequest {
  readonly path: string;
  readonly body?: Uint8Array;
  readonly signal: AbortSignal;
}

/**
 * Dispatches Local-owner Desktop handoff and Inbox-open routes (`/api/handoff/focus`,
 * `/api/handoff/presence`, `/api/inbox/open`, `/api/push/register`) onto `NotificationsService`
 * over Desktop's shared Unix domain socket mux (SIGO-862).
 */
export async function dispatchProtoNotificationsRoute(
  unix: DesktopUnixDaemonConnection,
  request: ProtoNotificationsRouteRequest,
): Promise<Response | undefined> {
  const pathname = request.path.split("?", 1)[0] ?? request.path;
  if (!isProtoNotificationsPath(pathname)) {
    return undefined;
  }
  if (request.body && request.body.byteLength > MAX_LOCAL_API_BODY_BYTES) {
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  }
  const json = parseJsonBody(request.body);
  if (!json.ok) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  try {
    const session = await unix.session(request.signal);
    const reply = await callProtoNotificationsChannelRoute(
      session,
      pathname,
      json.value,
      request.signal,
    );
    if (!reply) return undefined;
    return Response.json(reply.body ?? {}, { status: reply.status });
  } catch (error: unknown) {
    if (request.signal.aborted || error instanceof EnvironmentUpdateRequired) throw error;
    if (isDaemonRpcError(error) && error.status === StatusCode.UNIMPLEMENTED) return undefined;
    throw error;
  }
}
