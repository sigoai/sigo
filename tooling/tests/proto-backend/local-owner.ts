import {
  decodeProtoEnvironmentStreamEvent,
  streamProtoEnvironment,
} from "../../../contexts/environment/src/client/proto-hello.ts";
import { applyEnvironmentStreamEvent } from "../../../contexts/environment/src/contract.ts";
import {
  EnvironmentStreamService,
  createDaemonRpcClient,
  isDaemonRpcError,
  StatusCode,
} from "../../../packages/daemon-protocol/src/index.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import type { ProtoBackendRegistry } from "./registry.ts";

/**
 * Open a Web `Response` streaming NDJSON `EnvironmentStreamEvent` lines (or `TopicFrame` lines
 * when `body` contains `"subscription"`) backed by Protobuf `EnvironmentStreamService/StreamEnvironment`.
 */
export async function streamProtoEnvironmentAsNdjsonResponse(
  session: Session,
  onClose: () => void,
  signal?: AbortSignal,
  requestBody?: unknown,
): Promise<Response> {
  const isTopicSubscription =
    typeof requestBody === "object" && requestBody !== null && "subscription" in requestBody;
  const controller = new AbortController();
  const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  const iterable = rpc.serverStream(
    EnvironmentStreamService.method.streamEnvironment,
    {},
    { signal: active, priority: "metadata" },
  );
  const iterator = iterable[Symbol.asyncIterator]();

  // Pull the first frame before returning HTTP 200 so `core_unavailable` maps cleanly to 503.
  let firstEvent: ReturnType<typeof decodeProtoEnvironmentStreamEvent>;
  try {
    const first = await iterator.next();
    if (first.done) {
      rpc.dispose();
      onClose();
      return Response.json({ error: "core_unavailable" }, { status: 503 });
    }
    firstEvent = decodeProtoEnvironmentStreamEvent(first.value);
  } catch (error) {
    rpc.dispose();
    onClose();
    if (
      isDaemonRpcError(error) &&
      (error.status === StatusCode.UNAUTHENTICATED || error.status === StatusCode.PERMISSION_DENIED)
    ) {
      return Response.json(
        { error: error.domainCode || "local_owner_required" },
        { status: error.status === StatusCode.UNAUTHENTICATED ? 401 : 403 },
      );
    }
    return Response.json({ error: "core_unavailable" }, { status: 503 });
  }

  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(sink) {
      let projectionState =
        firstEvent && isTopicSubscription
          ? applyEnvironmentStreamEvent(undefined, firstEvent).state
          : undefined;
      let generation =
        firstEvent?.kind === "snapshot" && firstEvent.incarnation
          ? firstEvent.incarnation
          : crypto.randomUUID();
      let seq = 0;

      const emitSnapshotTopicFrame = (caughtUp: boolean) => {
        if (!projectionState) return;
        seq = Math.max(seq + 1, projectionState.revision, 1);
        const cursor = { generation, seq };
        const value = {
          kind: "snapshot" as const,
          revision: projectionState.revision,
          generation: projectionState.generation,
          reason: "initial" as const,
          incarnation: generation,
          directory: projectionState.directory,
          localCore: projectionState.localCore,
          machines: projectionState.machines,
        };
        sink.enqueue(encoder.encode(JSON.stringify({ kind: "snapshot", cursor, value }) + "\n"));
        if (caughtUp) {
          sink.enqueue(encoder.encode(JSON.stringify({ kind: "caught-up", cursor }) + "\n"));
        }
      };

      if (firstEvent !== undefined) {
        if (isTopicSubscription) {
          emitSnapshotTopicFrame(true);
        } else {
          sink.enqueue(encoder.encode(JSON.stringify(firstEvent) + "\n"));
        }
      }
      void (async () => {
        try {
          while (!active.aborted) {
            const next = await iterator.next();
            if (next.done) break;
            const decoded = decodeProtoEnvironmentStreamEvent(next.value);
            if (decoded === undefined) continue;
            if (isTopicSubscription) {
              if (decoded.kind === "heartbeat") continue;
              if (decoded.kind === "snapshot" && decoded.incarnation) {
                generation = decoded.incarnation;
              }
              projectionState = applyEnvironmentStreamEvent(projectionState, decoded).state;
              emitSnapshotTopicFrame(false);
            } else {
              sink.enqueue(encoder.encode(JSON.stringify(decoded) + "\n"));
            }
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

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-store, no-transform",
    },
  });
}

/**
 * Register Local owner Environment stream route over the Rust Host daemon Unix socket.
 */
export function registerProtoLocalOwnerRoutes(registry: ProtoBackendRegistry): void {
  registry.registerLocalOwnerRoute("/api/environment/stream", async (context, body) => {
    const client = await connectProtoLocalDaemon(context.stateDirectory);
    return streamProtoEnvironmentAsNdjsonResponse(
      client.session,
      () => client.close(),
      context.signal,
      body,
    );
  });
}

export { streamProtoEnvironment };
