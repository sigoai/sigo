import {
  getProtoInbox,
  markProtoInbox,
  ProtoInboxCoreUnavailableError,
  ProtoInboxInvalidRequestError,
  ProtoInboxUnauthorizedError,
  streamProtoInboxEvents,
  type StreamProtoInboxOptions,
} from "../../../contexts/terminals/src/client/proto-inbox.ts";
import {
  extendedInboxMarkRequestSchema,
  inboxResumeRequestSchema,
} from "../../../contexts/terminals/src/contract.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import type { ProtoBackendRegistry } from "./registry.ts";

function mapProtoInboxErrorToResponse(error: unknown): Response {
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

/**
 * Register SIGO-846 Inbox snapshot, stream, and mark routes onto the shared proto test-helper
 * registry (see `docs/agents/proto-test-helpers.md`).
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

  registry.registerLocalOwnerRoute("/api/inbox/mark", async (context, body) => {
    const client = await connectProtoLocalDaemon(context.stateDirectory);
    try {
      return await markProtoInboxAsResponse(client.session, body, context.signal);
    } finally {
      client.close();
    }
  });
}
