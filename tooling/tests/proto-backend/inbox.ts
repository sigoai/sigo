import { z } from "zod";

import { topicCursorSchema } from "../../../contexts/relay/src/contract.ts";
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
  streamProtoInboxDisplay,
  streamProtoInboxEvents,
  type StreamProtoInboxOptions,
} from "../../../contexts/terminals/src/client/proto-inbox.ts";
import {
  extendedInboxMarkRequestSchema,
  inboxPreviewRequestSchema,
  inboxReplyRequestSchema,
  inboxResumeRequestSchema,
  OPERATION_APPROVAL_PATH,
  operationApprovalDecisionSchema,
} from "../../../contexts/terminals/src/contract.ts";
import { createDaemonRpcClient } from "../../../packages/daemon-protocol/src/index.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import { createDevice, openTestChannel, type EnvironmentTarget } from "../environment-client.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import type { ProtoBackendRegistry } from "./registry.ts";
import { INBOX_DISPLAY_SUBSCRIPTION_PATH } from "./test-paths.ts";
import { typedRoute, type TypedRoute } from "./typed-routes.ts";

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

const markBody = z.object({ mark: extendedInboxMarkRequestSchema });
// Device calls wrap the decision; Local owner calls send it alone.
const approvalBody = z.union([
  z.object({ approval: operationApprovalDecisionSchema }).transform(({ approval }) => approval),
  operationApprovalDecisionSchema,
]);

/** Path-style names that specs use for Inbox calls; no product client sends them. */
const INBOX_ROUTES: Readonly<Record<string, TypedRoute>> = {
  "/api/inbox": typedRoute(z.unknown(), (rpc, _body, signal) => getProtoInbox(rpc, signal)),
  "/api/inbox/mark": typedRoute(markBody, (rpc, { mark }, signal) =>
    markProtoInbox(rpc, mark.entry, mark.action, signal),
  ),
  "/api/inbox/preview": typedRoute(inboxPreviewRequestSchema, (rpc, { request }, signal) =>
    previewProtoInbox(rpc, request, signal),
  ),
  "/api/inbox/reply": typedRoute(inboxReplyRequestSchema, (rpc, { request, input }, signal) =>
    replyProtoInbox(rpc, request, input, signal),
  ),
  [OPERATION_APPROVAL_PATH]: typedRoute(approvalBody, (rpc, { requestId, decision }, signal) =>
    decideProtoOperationApproval(rpc, requestId, decision, signal),
  ),
};

/** Run one unary Inbox call on a mux `Session` and answer like the former `/api/inbox*` route. */
export async function callProtoInboxUnaryAsResponse(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const route = INBOX_ROUTES[path];
  if (!route) return Response.json({ error: "not_found" }, { status: 404 });
  const call = route(body);
  if (!call) return Response.json({ error: "invalid_request" }, { status: 400 });
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    return Response.json(await call(rpc, signal));
  } catch (error) {
    return mapProtoInboxErrorToResponse(error);
  } finally {
    rpc.dispose();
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
  const request = z.object({ cursor: topicCursorSchema.optional() }).safeParse(body ?? {});
  if (!request.success) {
    onClose();
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const controller = new AbortController();
  const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  const events = streamProtoInboxDisplay(rpc, request.data.cursor, active);
  function finish() {
    rpc.dispose();
    onClose();
  }
  try {
    let next = await events.next();
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async pull(sink) {
        if (next.done) {
          finish();
          sink.close();
          return;
        }
        const event = next.value;
        sink.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        next = await events.next();
      },
      cancel() {
        controller.abort();
        finish();
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "application/x-ndjson",
        "Cache-Control": "no-store, no-transform",
      },
    });
  } catch (error) {
    finish();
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
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  const iterable = streamProtoInboxEvents(rpc, active, {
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

/**
 * Register SIGO-846 / SIGO-861 Inbox snapshot, stream, mark, quick reply (`preview`, `reply`),
 * and display topic routes for both Local owner and Trusted Relay devices onto the shared proto
 * test-helper registry (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoInboxRoutes(registry: ProtoBackendRegistry): void {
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

  for (const path of Object.keys(INBOX_ROUTES)) {
    registry.registerLocalOwnerRoute(path, async (context, body) => {
      const client = await connectProtoLocalDaemon(context.stateDirectory);
      try {
        return await callProtoInboxUnaryAsResponse(client.session, path, body, context.signal);
      } finally {
        client.close();
      }
    });
  }

  for (const path of Object.keys(INBOX_ROUTES)) {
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
