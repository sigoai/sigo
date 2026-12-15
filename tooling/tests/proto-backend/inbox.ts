import {
  callProtoInboxChannelRoute,
  getProtoInbox,
  markProtoInbox,
  openProtoInboxDisplayChannelRead,
  ProtoInboxCoreUnavailableError,
  ProtoInboxInvalidRequestError,
  ProtoInboxOutcomeUnknownError,
  ProtoInboxRequestUnavailableError,
  ProtoInboxSessionEndedError,
  ProtoInboxUnauthorizedError,
  streamProtoInboxEvents,
  type StreamProtoInboxOptions,
} from "../../../contexts/terminals/src/client/proto-inbox.ts";
import {
  extendedInboxMarkRequestSchema,
  INBOX_DISPLAY_SUBSCRIPTION_PATH,
  inboxResumeRequestSchema,
} from "../../../contexts/terminals/src/contract.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import { createDevice, openTestChannel, type EnvironmentTarget } from "../environment-client.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import type { ProtoBackendRegistry } from "./registry.ts";

function isSession(value: unknown): value is Session {
  return (
    typeof value === "object" &&
    value !== null &&
    "openStream" in value &&
    typeof value.openStream === "function" &&
    "close" in value &&
    typeof value.close === "function"
  );
}

function mapProtoInboxErrorToResponse(error: unknown): Response {
  if (error instanceof ProtoInboxOutcomeUnknownError) {
    return Response.json({ error: "outcome_unknown", outcomeUnknown: true }, { status: 504 });
  }
  if (error instanceof ProtoInboxSessionEndedError) {
    return Response.json({ error: "session_ended" }, { status: 410 });
  }
  if (error instanceof ProtoInboxRequestUnavailableError) {
    return Response.json({ error: "request_unavailable" }, { status: 404 });
  }
  if (error instanceof ProtoInboxCoreUnavailableError) {
    return Response.json({ error: "core_unavailable" }, { status: 503 });
  }
  if (error instanceof ProtoInboxInvalidRequestError) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  if (error instanceof ProtoInboxUnauthorizedError) {
    return Response.json({ error: "session_required" }, { status: 401 });
  }
  return Response.json({ error: "core_unavailable" }, { status: 503 });
}

/**
 * Call `InboxService/GetInbox` over an established mux `Session` and return a Web `Response`
 * matching `POST /api/inbox`.
 */
export async function getProtoInboxAsResponse(
  session: Session,
  signal?: AbortSignal,
): Promise<Response> {
  try {
    const inbox = await getProtoInbox(session, signal);
    return Response.json(inbox, { status: 200 });
  } catch (error) {
    return mapProtoInboxErrorToResponse(error);
  }
}

/**
 * Call `InboxService/MarkInbox` over an established mux `Session` and return a Web `Response`
 * matching `POST /api/inbox/mark`.
 */
export async function markProtoInboxAsResponse(
  session: Session,
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const parsed =
    typeof body === "object" && body !== null && "mark" in body
      ? extendedInboxMarkRequestSchema.safeParse(body.mark)
      : undefined;
  if (!parsed?.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  try {
    const result = await markProtoInbox(session, parsed.data.entry, parsed.data.action, signal);
    return Response.json(result, { status: 200 });
  } catch (error) {
    return mapProtoInboxErrorToResponse(error);
  }
}

/**
 * Call `InboxService/PreviewInbox` or `InboxService/ReplyInbox` over an established mux `Session`
 * and return a Web `Response` matching `POST /api/inbox/preview` or `POST /api/inbox/reply`.
 */
export async function callProtoInboxUnaryAsResponse(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  try {
    const reply = await callProtoInboxChannelRoute(session, path, body, signal);
    if (!reply) {
      return Response.json({ error: "not_found" }, { status: 404 });
    }
    return Response.json(reply.body ?? {}, { status: reply.status });
  } catch (error) {
    return mapProtoInboxErrorToResponse(error);
  }
}

/**
 * Open a Web `Response` streaming NDJSON display topic frames backed by
 * `InboxService/StreamInboxDisplay` over the given `Session`.
 */
export async function streamProtoInboxDisplayAsNdjsonResponse(
  session: Session,
  onClose: () => void,
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  try {
    const channelRead = await openProtoInboxDisplayChannelRead(session, body, signal);
    if (channelRead.head.status !== 200) {
      const chunks: Uint8Array[] = [];
      for await (const chunk of channelRead.body) chunks.push(chunk);
      onClose();
      return new Response(Buffer.concat(chunks), {
        status: channelRead.head.status,
        headers: channelRead.head.headers,
      });
    }
    const iterator = channelRead.body[Symbol.asyncIterator]();
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await iterator.next();
        if (next.done) {
          onClose();
          controller.close();
        } else {
          controller.enqueue(next.value);
        }
      },
      async cancel() {
        await iterator.return?.().catch(() => undefined);
        onClose();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/x-ndjson",
        "Cache-Control": "no-store, no-transform",
      },
    });
  } catch (error) {
    onClose();
    return mapProtoInboxErrorToResponse(error);
  }
}

/**
 * Open a Web `Response` streaming NDJSON `InboxEvent` lines backed by Protobuf
 * `InboxService/StreamInbox` over the given `Session`.
 */
export async function streamProtoInboxAsNdjsonResponse(
  session: Session,
  onClose: () => void,
  body: unknown,
  signal?: AbortSignal,
  options: StreamProtoInboxOptions = {},
): Promise<Response> {
  const parsedResume = inboxResumeRequestSchema.safeParse(body ?? {});
  if (!parsedResume.success) {
    onClose();
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const resumeCursor = parsedResume.data.resume?.cursor;
  const controller = new AbortController();
  const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const iterable = streamProtoInboxEvents(session, active, {
    ...options,
    ...(parsedResume.data.resume !== undefined && { enableResume: true }),
    ...(resumeCursor !== undefined && { resumeCursor }),
  });
  const iterator = iterable[Symbol.asyncIterator]();

  // Pull the first frame before returning HTTP 200 so `core_unavailable` maps cleanly to 503.
  let firstEvent: unknown;
  try {
    const first = await iterator.next();
    if (first.done) {
      onClose();
      return Response.json({ error: "core_unavailable" }, { status: 503 });
    }
    firstEvent = first.value;
  } catch (error) {
    onClose();
    return mapProtoInboxErrorToResponse(error);
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(sink) {
      if (firstEvent !== undefined) {
        sink.enqueue(encoder.encode(JSON.stringify(firstEvent) + "\n"));
      }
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
          onClose();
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
      onClose();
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

function responseToNdjsonStream(response: Response, onClose: () => void) {
  async function* lines() {
    let pending = "";
    const decode = new TextDecoder();
    const reader = response.body?.getReader();
    try {
      if (!reader) return;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        pending += decode.decode(chunk.value, { stream: true });
        for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
          yield JSON.parse(pending.slice(0, end)) as unknown;
          pending = pending.slice(end + 1);
        }
      }
    } finally {
      await reader?.cancel();
      onClose();
    }
  }
  return { status: response.status, lines: lines(), close: onClose };
}

const DEVICE_UNARY_INBOX_PATHS = [
  "/api/inbox",
  "/api/inbox/mark",
  "/api/inbox/preview",
  "/api/inbox/reply",
  "/api/inbox/approval",
] as const;

/**
 * Register SIGO-846 / SIGO-861 Inbox snapshot, stream, mark, quick reply (`preview`, `reply`),
 * and display topic routes for both Local owner and Trusted Relay devices onto the shared proto
 * test-helper registry (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoInboxRoutes(registry: ProtoBackendRegistry): void {
  registry.registerLocalOwnerRoute("/api/inbox", async (context) => {
    const client = await connectProtoLocalDaemon(context.stateDirectory);
    try {
      return await getProtoInboxAsResponse(client.session, context.signal);
    } finally {
      client.close();
    }
  });

  registry.registerLocalOwnerRoute("/api/inbox/stream", async (context, body) => {
    const client = await connectProtoLocalDaemon(context.stateDirectory);
    return streamProtoInboxAsNdjsonResponse(
      client.session,
      () => client.close(),
      body,
      context.signal,
    );
  });

  registry.registerLocalOwnerRoute(INBOX_DISPLAY_SUBSCRIPTION_PATH, async (context, body) => {
    const client = await connectProtoLocalDaemon(context.stateDirectory);
    return streamProtoInboxDisplayAsNdjsonResponse(
      client.session,
      () => client.close(),
      body,
      context.signal,
    );
  });

  registry.registerLocalOwnerRoute("/api/inbox/mark", async (context, body) => {
    const client = await connectProtoLocalDaemon(context.stateDirectory);
    try {
      return await markProtoInboxAsResponse(client.session, body, context.signal);
    } finally {
      client.close();
    }
  });

  for (const path of ["/api/inbox/preview", "/api/inbox/reply", "/api/inbox/approval"] as const) {
    registry.registerLocalOwnerRoute(path, async (context, body) => {
      const client = await connectProtoLocalDaemon(context.stateDirectory);
      try {
        return await callProtoInboxUnaryAsResponse(client.session, path, body, context.signal);
      } finally {
        client.close();
      }
    });
  }

  for (const path of DEVICE_UNARY_INBOX_PATHS) {
    registry.registerDeviceRequestHandler(
      path,
      async (target, routePath, body, existingSession) => {
        const envTarget = target as EnvironmentTarget;
        const provided = isSession(existingSession) ? existingSession : undefined;
        if (!provided) {
          const temporary = await openTestChannel(envTarget, await createDevice());
          try {
            const response = await callProtoInboxUnaryAsResponse(
              temporary.session,
              routePath,
              body,
              AbortSignal.timeout(15_000),
            );
            return {
              status: response.status,
              body: await response.json().catch(() => undefined),
              session: undefined,
            };
          } finally {
            temporary.session.close();
          }
        }
        const response = await callProtoInboxUnaryAsResponse(
          provided,
          routePath,
          body,
          AbortSignal.timeout(15_000),
        );
        return {
          status: response.status,
          body: await response.json().catch(() => undefined),
          session: provided,
        };
      },
    );
  }

  registry.registerDeviceStreamHandler(
    "/api/inbox/stream",
    async (_target, _path, body, existingSession) => {
      if (!isSession(existingSession)) {
        throw new Error("Proto /api/inbox/stream requires an active Noise NK session.");
      }
      const controller = new AbortController();
      const response = await streamProtoInboxAsNdjsonResponse(
        existingSession,
        () => {},
        body,
        AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]),
      );
      return responseToNdjsonStream(response, () => controller.abort());
    },
  );

  registry.registerDeviceStreamHandler(
    INBOX_DISPLAY_SUBSCRIPTION_PATH,
    async (_target, _path, body, existingSession) => {
      if (!isSession(existingSession)) {
        throw new Error("Proto inbox-display topic requires an active Noise NK session.");
      }
      const controller = new AbortController();
      const response = await streamProtoInboxDisplayAsNdjsonResponse(
        existingSession,
        () => {},
        body,
        AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]),
      );
      return responseToNdjsonStream(response, () => controller.abort());
    },
  );
}
