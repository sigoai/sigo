import { encodeProtoLayoutIntent } from "../../../contexts/layout/src/client/layout-intent-codec.ts";
import {
  decodeLayoutView,
  decodeVersionedLayout,
  readLayout,
} from "../../../contexts/layout/src/client/layout-rpc.ts";
import {
  isUnsupportedIntent,
  layoutEditSchema,
  layoutTargetSchema,
  layoutWatchTargetSchema,
} from "../../../contexts/layout/src/contract.ts";
import {
  createDaemonRpcClient,
  DOMAIN_CODES,
  isDaemonRpcError,
  LayoutService,
  StatusCode,
  type DaemonRpcClient,
  type WatchLayoutResponse,
} from "../../../packages/daemon-protocol/src/index.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import { createDevice, openTestChannel, type EnvironmentTarget } from "../environment-client.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import type { ProtoBackendRegistry, ProtoLocalOwnerContext } from "./registry.ts";

const REJECTION_STATUS: Readonly<Record<string, number>> = {
  invalid_worktree: 400,
  invalid_worktree_name: 400,
  invalid_branch: 400,
  worktree_exists: 422,
  worktree_failed: 503,
};

function mapLayoutErrorToHttpResponse(error: unknown): Response {
  const rpcErr = isDaemonRpcError(error) ? error : undefined;
  if (rpcErr) {
    if (rpcErr.domainCode === DOMAIN_CODES.UNSUPPORTED_INTENT) {
      return Response.json({ error: DOMAIN_CODES.UNSUPPORTED_INTENT }, { status: 400 });
    }
    if (
      rpcErr.domainCode === DOMAIN_CODES.INVALID_REQUEST ||
      rpcErr.status === StatusCode.INVALID_ARGUMENT
    ) {
      return Response.json({ error: DOMAIN_CODES.INVALID_REQUEST }, { status: 400 });
    }
    if (
      rpcErr.domainCode === DOMAIN_CODES.CORE_UNAVAILABLE ||
      rpcErr.status === StatusCode.NOT_FOUND
    ) {
      return Response.json({ error: DOMAIN_CODES.CORE_UNAVAILABLE }, { status: 404 });
    }
    if (
      rpcErr.domainCode === DOMAIN_CODES.CONTROL_DENIED ||
      rpcErr.status === StatusCode.PERMISSION_DENIED
    ) {
      return Response.json(
        { error: rpcErr.domainCode || DOMAIN_CODES.CONTROL_DENIED },
        { status: 403 },
      );
    }
    if (rpcErr.status === StatusCode.UNAUTHENTICATED) {
      return Response.json({ error: rpcErr.domainCode || "session_required" }, { status: 401 });
    }
    if (
      rpcErr.domainCode === DOMAIN_CODES.OUTCOME_UNKNOWN ||
      rpcErr.status === StatusCode.DEADLINE_EXCEEDED
    ) {
      return Response.json(
        { error: DOMAIN_CODES.OUTCOME_UNKNOWN, outcomeUnknown: true },
        { status: 504 },
      );
    }
    if (
      rpcErr.domainCode === DOMAIN_CODES.LAYOUT_UNAVAILABLE ||
      rpcErr.status === StatusCode.UNAVAILABLE
    ) {
      return Response.json({ error: DOMAIN_CODES.LAYOUT_UNAVAILABLE }, { status: 503 });
    }
    return Response.json({ error: rpcErr.domainCode || "layout_unavailable" }, { status: 503 });
  }
  throw error;
}

/** Handle `/api/layout` or `/api/layout/edit` over an established `DaemonRpcClient`. */
export async function callProtoLayoutHttpRoute(
  rpc: DaemonRpcClient,
  path: "/api/layout" | "/api/layout/edit",
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  if (path === "/api/layout") {
    const target = layoutTargetSchema.safeParse(body);
    if (!target.success) {
      return Response.json({ error: DOMAIN_CODES.INVALID_REQUEST }, { status: 400 });
    }
    try {
      const view = await readLayout(rpc, target.data.coreId, signal);
      return Response.json(view, { status: 200 });
    } catch (error) {
      return mapLayoutErrorToHttpResponse(error);
    }
  }

  const edit = layoutEditSchema.safeParse(body);
  if (!edit.success) {
    if (isUnsupportedIntent(body)) {
      return Response.json({ error: DOMAIN_CODES.UNSUPPORTED_INTENT }, { status: 400 });
    }
    return Response.json({ error: DOMAIN_CODES.INVALID_REQUEST }, { status: 400 });
  }
  try {
    const { coreId, version, intent } = edit.data;
    const { result } = await rpc.unary(
      LayoutService.method.editLayout,
      { coreId, version, intent: encodeProtoLayoutIntent(intent) },
      { deadlineMs: 20_000, ...(signal && { signal }) },
    );
    switch (result.case) {
      case "settled": {
        const { $typeName: _, snapshot, releaseFailures, ...settled } = result.value;
        return Response.json({
          obsolete: settled.obsolete,
          ...(settled.createdTabId !== undefined && { createdTabId: settled.createdTabId }),
          ...(settled.createdPaneId !== undefined && { createdPaneId: settled.createdPaneId }),
          ...(settled.focusedPaneId !== undefined && { focusedPaneId: settled.focusedPaneId }),
          ...(settled.needsConfirmation && { needsConfirmation: true }),
          snapshot: decodeVersionedLayout(snapshot),
          ...(releaseFailures.length > 0 && {
            releaseFailures: releaseFailures.map(({ terminalId, operation, reason }) => ({
              terminalId,
              operation,
              reason,
            })),
          }),
        });
      }
      case "terminalCreated":
        return Response.json({
          obsolete: false,
          snapshot: decodeVersionedLayout(result.value.snapshot),
          ...(result.value.tabCreated && { createdTabId: result.value.tabId }),
          createdPaneId: result.value.paneId,
        });
      case "conflict":
        return Response.json(decodeVersionedLayout(result.value.snapshot), { status: 409 });
      case "rejected": {
        const { code } = result.value;
        return Response.json({ error: code }, { status: REJECTION_STATUS[code] ?? 400 });
      }
      default:
        throw new Error("EditLayout returned no result.");
    }
  } catch (error) {
    return mapLayoutErrorToHttpResponse(error);
  }
}

function readWatchEvent(frame: WatchLayoutResponse): object {
  const { version, value, ...projections } = decodeLayoutView(frame);
  return {
    kind: "snapshot",
    ...(frame.coreId && { coreId: frame.coreId }),
    snapshot: { version, value },
    ...projections,
  };
}

/**
 * Open a Web `Response` streaming NDJSON `LayoutStreamEvent` lines backed by Protobuf
 * `LayoutService/WatchLayout` over the given `Session`.
 */
export async function streamProtoLayoutWatchAsNdjsonResponse(
  session: Session,
  body: unknown,
  onClose: () => void,
  signal?: AbortSignal,
): Promise<Response> {
  const target = layoutWatchTargetSchema.safeParse(body);
  if (!target.success) {
    onClose();
    return Response.json({ error: DOMAIN_CODES.INVALID_REQUEST }, { status: 400 });
  }
  const coreIds = "coreIds" in target.data ? target.data.coreIds : [target.data.coreId];
  const controller = new AbortController();
  const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  const iterable = rpc.serverStream(
    LayoutService.method.watchLayout,
    { coreIds },
    { signal: active, priority: "metadata" },
  );
  const iterator = iterable[Symbol.asyncIterator]();

  let firstEvent: unknown;
  try {
    const first = await iterator.next();
    if (first.done) {
      rpc.dispose();
      onClose();
      return Response.json({ error: DOMAIN_CODES.LAYOUT_UNAVAILABLE }, { status: 503 });
    }
    firstEvent = readWatchEvent(first.value);
  } catch (error) {
    rpc.dispose();
    onClose();
    return mapLayoutErrorToHttpResponse(error);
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
            const decoded = readWatchEvent(next.value);
            sink.enqueue(encoder.encode(JSON.stringify(decoded) + "\n"));
          }
        } catch {
          // Stream cancelled or daemon closed.
        } finally {
          rpc.dispose();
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
      rpc.dispose();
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

async function handleDeviceLayoutRequest(
  target: unknown,
  path: "/api/layout" | "/api/layout/edit",
  body: unknown,
  existingSession?: unknown,
): Promise<{ status: number; body: unknown; session: unknown }> {
  const provided = isSession(existingSession) ? existingSession : undefined;
  const runOnSession = async (session: Session) => {
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const response = await callProtoLayoutHttpRoute(rpc, path, body, AbortSignal.timeout(20_000));
      const parsedBody: unknown = await response.json().catch(() => ({}));
      return { status: response.status, body: parsedBody };
    } finally {
      rpc.dispose();
    }
  };
  if (!provided) {
    const temporary = await openTestChannel(target as EnvironmentTarget, await createDevice());
    try {
      const reply = await runOnSession(temporary.session);
      return { ...reply, session: undefined };
    } finally {
      temporary.session.close();
    }
  }
  return { ...(await runOnSession(provided)), session: provided };
}

async function handleLocalOwnerLayoutUnary(
  path: "/api/layout" | "/api/layout/edit",
  context: ProtoLocalOwnerContext,
  body: unknown,
): Promise<Response> {
  const client = await connectProtoLocalDaemon(context.stateDirectory);
  try {
    return await callProtoLayoutHttpRoute(client.rpc, path, body, context.signal);
  } finally {
    client.close();
  }
}

async function handleLocalOwnerLayoutWatch(
  context: ProtoLocalOwnerContext,
  body: unknown,
): Promise<Response> {
  const client = await connectProtoLocalDaemon(context.stateDirectory);
  return streamProtoLayoutWatchAsNdjsonResponse(
    client.session,
    body,
    () => client.close(),
    context.signal,
  );
}

/**
 * Register SIGO-841 Layout read, edit, and watch Protobuf routes onto the shared proto
 * test-helper registry (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoLayoutRoutes(registry: ProtoBackendRegistry): void {
  registry.registerLocalOwnerRoute("/api/layout", (context, body) =>
    handleLocalOwnerLayoutUnary("/api/layout", context, body),
  );
  registry.registerLocalOwnerRoute("/api/layout/edit", (context, body) =>
    handleLocalOwnerLayoutUnary("/api/layout/edit", context, body),
  );
  registry.registerLocalOwnerRoute("/api/layout/watch", (context, body) =>
    handleLocalOwnerLayoutWatch(context, body),
  );
  for (const path of ["/api/layout", "/api/layout/edit"] as const) {
    registry.registerDeviceRequestHandler(path, (target, _routePath, body, session) =>
      handleDeviceLayoutRequest(target, path, body, session),
    );
  }
}
