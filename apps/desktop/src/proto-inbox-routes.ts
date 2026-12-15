import { isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import {
  INBOX_DISPLAY_SUBSCRIPTION_PATH,
  inboxResumeRequestSchema,
} from "@sigo/terminals/contract";
import {
  callProtoInboxChannelRoute,
  openProtoInboxDisplayChannelRead,
  ProtoInboxCoreUnavailableError,
  ProtoInboxInvalidRequestError,
  ProtoInboxRequestUnavailableError,
  ProtoInboxUnauthorizedError,
  streamProtoInboxEvents,
} from "@sigo/terminals/proto-inbox";

import type { DesktopUnixDaemonConnection } from "./unix-daemon-connection.ts";

const MAX_LOCAL_API_BODY_BYTES = 4096;
const INBOX_STREAM_PATH = "/api/inbox/stream";
const UNARY_INBOX_PATHS = new Set([
  "/api/inbox",
  "/api/inbox/mark",
  "/api/inbox/preview",
  "/api/inbox/reply",
  "/api/inbox/approval",
]);

export interface ProtoInboxRouteRequest {
  readonly path: string;
  readonly body?: Uint8Array;
  readonly signal: AbortSignal;
}

function parseJsonBody(body: Uint8Array | undefined): { ok: true; value: unknown } | { ok: false } {
  if (!body || body.byteLength === 0) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(body)) as unknown };
  } catch {
    return { ok: false };
  }
}

function mapProtoInboxErrorToResponse(error: unknown): Response | undefined {
  if (error instanceof ProtoInboxCoreUnavailableError) {
    return Response.json({ error: "core_unavailable" }, { status: 503 });
  }
  if (error instanceof ProtoInboxRequestUnavailableError) {
    return Response.json({ error: "request_unavailable" }, { status: 404 });
  }
  if (error instanceof ProtoInboxInvalidRequestError) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  if (error instanceof ProtoInboxUnauthorizedError) {
    return Response.json({ error: "session_required" }, { status: 401 });
  }
  return undefined;
}

/**
 * Dispatches Local-owner Inbox routes (`/api/inbox`, `/api/inbox/mark`, `/api/inbox/preview`,
 * `/api/inbox/reply`, `/api/inbox/stream`, and `/api/channel/topics/inbox-display`) onto
 * `InboxService` over Desktop's shared Unix domain socket mux (SIGO-861 / SIGO-863).
 */
export async function dispatchProtoInboxRoute(
  unix: DesktopUnixDaemonConnection,
  request: ProtoInboxRouteRequest,
): Promise<Response | undefined> {
  const pathname = request.path.split("?", 1)[0] ?? request.path;
  const isStream = pathname === INBOX_STREAM_PATH;
  const isDisplay = pathname === INBOX_DISPLAY_SUBSCRIPTION_PATH;
  if (!isStream && !isDisplay && !UNARY_INBOX_PATHS.has(pathname)) {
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

    if (isDisplay) {
      const channelRead = await openProtoInboxDisplayChannelRead(
        session,
        json.value,
        request.signal,
      );
      const iterator = channelRead.body[Symbol.asyncIterator]();
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const next = await iterator.next();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        },
        async cancel() {
          await iterator.return?.().catch(() => undefined);
        },
      });
      return new Response(stream, {
        status: channelRead.head.status,
        headers: channelRead.head.headers,
      });
    }

    if (isStream) {
      const parsed = inboxResumeRequestSchema.safeParse(json.value ?? {});
      if (!parsed.success) {
        return Response.json({ error: "invalid_request" }, { status: 400 });
      }
      const resumeCursor = parsed.data.resume?.cursor;
      const controller = new AbortController();
      const active = AbortSignal.any([request.signal, controller.signal]);
      const iterator = streamProtoInboxEvents(session, active, {
        ...(parsed.data.resume !== undefined && { enableResume: true }),
        ...(resumeCursor !== undefined && { resumeCursor }),
      })[Symbol.asyncIterator]();

      let firstEvent: unknown;
      try {
        const first = await iterator.next();
        if (first.done) {
          return Response.json({ error: "core_unavailable" }, { status: 503 });
        }
        firstEvent = first.value;
      } catch (error) {
        if (isDaemonRpcError(error) && error.status === StatusCode.UNIMPLEMENTED) return undefined;
        const mapped = mapProtoInboxErrorToResponse(error);
        if (mapped) return mapped;
        throw error;
      }

      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(sink) {
          sink.enqueue(encoder.encode(JSON.stringify(firstEvent) + "\n"));
          void (async () => {
            try {
              while (!active.aborted) {
                const next = await iterator.next();
                if (next.done) break;
                sink.enqueue(encoder.encode(JSON.stringify(next.value) + "\n"));
              }
            } catch {
              // Stream cancelled or daemon closed.
            } finally {
              try {
                sink.close();
              } catch {
                // Stream already closed.
              }
            }
          })();
        },
        cancel() {
          controller.abort();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": "application/x-ndjson",
          "Cache-Control": "no-store, no-transform",
        },
      });
    }

    const reply = await callProtoInboxChannelRoute(session, pathname, json.value, request.signal);
    if (!reply) return undefined;
    return Response.json(reply.body ?? {}, { status: reply.status });
  } catch (error: unknown) {
    if (request.signal.aborted || error instanceof EnvironmentUpdateRequired) throw error;
    if (isDaemonRpcError(error) && error.status === StatusCode.UNIMPLEMENTED) return undefined;
    const mapped = mapProtoInboxErrorToResponse(error);
    if (mapped) return mapped;
    throw error;
  }
}
