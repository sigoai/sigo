import {
  callProtoAccessOrCatalogRoute,
  isProtoAccessOrCatalogPath,
} from "../../../contexts/environment/src/client/proto-access.ts";
import { ENVIRONMENT_STREAM_PATH } from "../../../contexts/environment/src/contract.ts";
import {
  callProtoLayoutHttpRoute,
  callProtoNotificationsAsResponse,
  callProtoTerminalDirectoryHttpRoute,
  getProtoInboxAsResponse,
  isProtoNotificationsPath,
  isProtoTerminalDirectoryPath,
  markProtoInboxAsResponse,
  streamProtoEnvironmentAsNdjsonResponse,
  streamProtoInboxAsNdjsonResponse,
  streamProtoLayoutWatchAsNdjsonResponse,
  streamProtoTerminalPreviewsAsNdjsonResponse,
  type ProtoLocalDaemonClient,
} from "../proto-backend/index.ts";
import type { WorkbenchWire } from "./harness.ts";

// Local owner contract wire shared by Desktop (Unix socket) and the local browser (loopback
// WebSocket): each request runs its typed Protobuf RPC on its own mux session.

export type OwnerDaemonClient = Pick<ProtoLocalDaemonClient, "session" | "rpc" | "close">;

type StreamRoute = (
  client: OwnerDaemonClient,
  body: unknown,
  signal: AbortSignal,
) => Promise<Response>;

const STREAM_ROUTES: Readonly<Record<string, StreamRoute>> = {
  [ENVIRONMENT_STREAM_PATH]: (client, _body, signal) =>
    streamProtoEnvironmentAsNdjsonResponse(client.session, () => client.close(), signal),
  "/api/inbox/stream": (client, body, signal) =>
    streamProtoInboxAsNdjsonResponse(client.session, () => client.close(), body, signal),
  "/api/layout/watch": (client, body, signal) =>
    streamProtoLayoutWatchAsNdjsonResponse(client.session, body, () => client.close(), signal),
};

async function callUnary(
  { session, rpc }: OwnerDaemonClient,
  path: string,
  body: unknown,
  signal: AbortSignal,
): Promise<Response | undefined> {
  if (path === "/api/inbox") return getProtoInboxAsResponse(session, signal);
  if (path === "/api/inbox/mark") return markProtoInboxAsResponse(session, body, signal);
  if (path === "/api/layout" || path === "/api/layout/edit")
    return callProtoLayoutHttpRoute(rpc, path, body, signal);
  if (isProtoNotificationsPath(path))
    return callProtoNotificationsAsResponse(session, path, body, signal);
  if (isProtoTerminalDirectoryPath(path))
    return callProtoTerminalDirectoryHttpRoute(rpc, path, body, signal);
  if (isProtoAccessOrCatalogPath(path)) {
    const reply = await callProtoAccessOrCatalogRoute(session, path, body, signal);
    if (reply) return Response.json(reply.body ?? {}, { status: reply.status });
  }
  return undefined;
}

/**
 * Sends contract requests as typed RPCs on sessions from `connect`. `other` answers the paths that
 * have no shared typed client here.
 */
export function protoOwnerWire(
  connect: (signal: AbortSignal) => Promise<OwnerDaemonClient>,
  other: (
    path: string,
    body: string,
    signal: AbortSignal,
    client: OwnerDaemonClient,
  ) => Promise<Response>,
): WorkbenchWire {
  return {
    async post(path, text, signal) {
      let body: unknown;
      try {
        body = text ? JSON.parse(text) : {};
      } catch {
        return { response: Response.json({ error: "invalid_request" }, { status: 400 }) };
      }
      const client = await connect(signal);
      const stream = STREAM_ROUTES[path];
      // A stream closes its session when the stream ends.
      if (stream) return { response: await stream(client, body, signal) };
      if (
        path === "/api/terminal/previews" &&
        typeof body === "object" &&
        body !== null &&
        "subscription" in body
      ) {
        const response = await streamProtoTerminalPreviewsAsNdjsonResponse(
          client.session,
          body,
          () => client.close(),
          signal,
        );
        return { response };
      }
      try {
        const response = await callUnary(client, path, body, signal);
        return { response: response ?? (await other(path, text, signal, client)) };
      } finally {
        client.close();
      }
    },
  };
}
