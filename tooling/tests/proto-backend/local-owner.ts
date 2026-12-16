import { issueLocalOwnerToken, readLocalCredential } from "../../../contexts/access/src/server.ts";
import {
  decodeProtoEnvironmentStreamEvent,
  streamProtoEnvironment,
} from "../../../contexts/environment/src/client/proto-hello.ts";
import { applyEnvironmentStreamEvent } from "../../../contexts/environment/src/contract.ts";
import {
  LOCAL_CHANNEL_FRAME_BYTES,
  LOCAL_CHANNEL_PATH,
  LOCAL_CHANNEL_PROTOCOL,
} from "../../../contexts/relay/src/contract.ts";
import {
  EnvironmentStreamService,
  TerminalService,
  type DiagnosticsResponse,
  type ListCatalogResponse,
  type StatusResponse,
} from "../../../packages/daemon-protocol/src/gen/index.ts";
import {
  createDaemonRpcClient,
  EnvironmentService,
  isDaemonRpcError,
  StatusCode,
  type DaemonRpcClient,
  type HelloResponse,
  type RpcCallOptions,
} from "../../../packages/daemon-protocol/src/index.ts";
import {
  openLocalSession,
  type Carrier,
  type Session,
} from "../../../packages/secure-channel/src/index.ts";
import {
  connectProtoLocalDaemon,
  DEFAULT_PROTO_PROTOCOL_VERSIONS,
  type ProtoHelloOptions,
} from "./local-client.ts";
import type { ProtoBackendRegistry } from "./registry.ts";

type FrameListener = Parameters<Carrier["onMessage"]>[0];
type CloseListener = Parameters<Carrier["onClose"]>[0];

interface NodeWebSocketInit {
  readonly protocols?: string[];
  readonly headers?: Record<string, string>;
}

/**
 * Redeem a real Local owner cookie from the Rust loopback gateway (`POST /api/local/session`)
 * using the published `local-credential.json` in `stateDirectory`.
 */
export async function redeemProtoLocalOwnerCookie(
  stateDirectory: string,
  origin: string,
): Promise<string> {
  const credential = readLocalCredential(stateDirectory);
  if (!credential) {
    throw new Error(`Missing local credential in ${stateDirectory}.`);
  }
  const token = issueLocalOwnerToken(credential);
  const redeemed = await fetch(new URL("/api/local/session", origin), {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });
  if (redeemed.status !== 200) {
    throw new Error(`Local owner token redemption failed: ${redeemed.status}`);
  }
  const cookie = redeemed.headers.getSetCookie()[0]?.split(";")[0];
  if (!cookie) {
    throw new Error("Local owner token redemption returned no Set-Cookie header.");
  }
  return cookie;
}

/**
 * Node-side loopback WebSocket `Carrier` targeting `/api/channel/local` with `Origin` and `Cookie`
 * headers, compatible with `@sigo/secure-channel` `openLocalSession`.
 */
export function createNodeLoopbackChannelCarrier(
  origin: string | URL,
  cookie: string,
  signal?: AbortSignal,
): Carrier {
  const originUrl = typeof origin === "string" ? new URL(origin) : origin;
  const wsUrl = new URL(LOCAL_CHANNEL_PATH, originUrl);
  wsUrl.protocol = originUrl.protocol === "https:" ? "wss:" : "ws:";

  const WebSocketCtor = WebSocket as unknown as new (
    url: URL,
    init: NodeWebSocketInit,
  ) => WebSocket;
  const socket = new WebSocketCtor(wsUrl, {
    protocols: [LOCAL_CHANNEL_PROTOCOL],
    headers: { Cookie: cookie, Origin: originUrl.origin },
  });
  socket.binaryType = "arraybuffer";

  const messages = new Set<FrameListener>();
  const closures = new Set<CloseListener>();
  let failure: Error | undefined;

  function close(reason?: unknown) {
    if (failure) return;
    failure = reason instanceof Error ? reason : new Error("Loopback channel closed.");
    signal?.removeEventListener("abort", onAbort);
    for (const listener of closures) listener(failure);
    closures.clear();
    messages.clear();
    try {
      socket.close();
    } catch {
      // Socket already closing or closed.
    }
  }

  function onAbort() {
    close(signal?.reason ?? new Error("Loopback channel aborted."));
  }

  const ready = new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Loopback WebSocket error.")), {
      once: true,
    });
    socket.addEventListener("close", () => reject(new Error("Loopback channel closed.")), {
      once: true,
    });
  });
  void ready.catch(() => {});

  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }

  socket.addEventListener("message", ({ data }: { data: unknown }) => {
    if (failure) return;
    if (!(data instanceof ArrayBuffer) || data.byteLength === 0) {
      close(new Error("Invalid loopback WebSocket frame."));
      return;
    }
    const frame = new Uint8Array(data);
    for (const listener of messages) listener(frame);
  });
  socket.addEventListener("close", () => close(), { once: true });

  return {
    maxFrameSize: LOCAL_CHANNEL_FRAME_BYTES,
    async open() {
      if (failure) throw failure;
      await ready;
      if (failure) throw failure;
    },
    async writable() {
      if (failure) throw failure;
      await ready;
      if (failure) throw failure;
    },
    async send(bytes) {
      if (bytes.length === 0 || bytes.length > LOCAL_CHANNEL_FRAME_BYTES) {
        throw new Error("Invalid loopback channel frame length.");
      }
      await ready;
      if (failure) throw failure;
      socket.send(bytes);
    },
    close,
    onClose(listener) {
      if (failure) listener(failure);
      else closures.add(listener);
      return () => closures.delete(listener);
    },
    onMessage(listener) {
      messages.add(listener);
      return () => messages.delete(listener);
    },
  };
}

export interface ProtoLoopbackDaemonClient {
  readonly session: Session;
  readonly rpc: DaemonRpcClient;
  hello(options?: ProtoHelloOptions): Promise<HelloResponse>;
  status(options?: RpcCallOptions): Promise<StatusResponse>;
  diagnostics(options?: RpcCallOptions): Promise<DiagnosticsResponse>;
  listCatalog(options?: RpcCallOptions): Promise<ListCatalogResponse>;
  streamEnvironment(signal: AbortSignal): ReturnType<typeof streamProtoEnvironment>;
  close(): void;
}

/**
 * Connect to the Rust loopback WebSocket mux gateway (`/api/channel/local`) as an authenticated
 * Local owner using `cookie`.
 */
export async function connectProtoLoopbackDaemon(
  origin: string | URL,
  cookie: string,
  signal?: AbortSignal,
): Promise<ProtoLoopbackDaemonClient> {
  const carrier = createNodeLoopbackChannelCarrier(origin, cookie, signal);
  const session = await openLocalSession(carrier, "initiator");
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  return {
    session,
    rpc,
    hello(options = {}) {
      return rpc.unary(
        EnvironmentService.method.hello,
        {
          protocolVersions: [...(options.protocolVersions ?? DEFAULT_PROTO_PROTOCOL_VERSIONS)],
          appVersion: options.appVersion ?? "0.0.0-test",
          features: [...(options.features ?? [])],
        },
        options.callOptions,
      );
    },
    status(options) {
      return rpc.unary(EnvironmentService.method.status, {}, options);
    },
    diagnostics(options) {
      return rpc.unary(EnvironmentService.method.diagnostics, {}, options);
    },
    listCatalog(options) {
      return rpc.unary(TerminalService.method.listCatalog, {}, options);
    },
    streamEnvironment(streamSignal) {
      return streamProtoEnvironment(session, streamSignal);
    },
    close() {
      rpc.dispose();
      session.close();
    },
  };
}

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
 * Register SIGO-830 Local owner session and loopback Environment stream routes onto the shared
 * proto test-helper registry (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoLocalOwnerRoutes(registry: ProtoBackendRegistry): void {
  registry.registerLocalOwnerRoute("/api/local/session", async (context, body) => {
    return fetch(new URL("/api/local/session", context.origin), {
      method: "POST",
      headers: { Origin: context.origin, "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
      ...(context.signal && { signal: context.signal }),
    });
  });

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
