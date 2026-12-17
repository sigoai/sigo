import { createFilesClient } from "../../../contexts/files/src/client/files-rpc.ts";
import type { FilesChannelEndReason } from "../../../contexts/files/src/contract.ts";
import {
  LOCAL_CHANNEL_PATH,
  LOCAL_CHANNEL_PROTOCOL,
} from "../../../contexts/relay/src/contract.ts";
import {
  createDaemonRpcClient,
  FilesService,
  isDaemonRpcError,
  StatusCode,
} from "../../../packages/daemon-protocol/src/index.ts";
import {
  openLocalSession,
  type Carrier,
  type Session,
} from "../../../packages/secure-channel/src/index.ts";
import type { TestFilesChannel } from "../files-channel.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import { redeemProtoLocalOwnerCookie } from "./local-owner.ts";
import { decodeProtoOwnerCookie, type ProtoBackendRegistry } from "./registry.ts";

interface LoopbackFilesOptions {
  readonly originHeader?: string;
  readonly protocol?: string;
}

interface NodeWebSocketInit {
  readonly protocols?: string[];
  readonly headers?: Record<string, string>;
}

type FrameListener = Parameters<Carrier["onMessage"]>[0];
type CloseListener = Parameters<Carrier["onClose"]>[0];

function isSession(value: unknown): value is Session {
  return (
    typeof value === "object" &&
    value !== null &&
    "openStream" in value &&
    typeof value.openStream === "function" &&
    "closed" in value
  );
}

/**
 * Open a Node loopback WebSocket `Carrier` targeting `/api/channel/local` with caller-supplied
 * `Cookie`, `Origin`, and `Sec-WebSocket-Protocol` headers so security-boundary tests exercise
 * the real Rust loopback upgrade checks (401/403/426).
 */
async function openNodeLoopbackWsCarrier(
  origin: string,
  cookie: string | undefined,
  options?: LoopbackFilesOptions,
): Promise<{ status: number; carrier?: Carrier }> {
  const originUrl = new URL(origin);
  const wsUrl = new URL(LOCAL_CHANNEL_PATH, originUrl);
  wsUrl.protocol = originUrl.protocol === "https:" ? "wss:" : "ws:";

  const headers: Record<string, string> = {
    Origin: options?.originHeader ?? originUrl.origin,
    ...(cookie ? { Cookie: cookie } : {}),
  };
  const WebSocketCtor = WebSocket as unknown as new (
    url: URL,
    init: NodeWebSocketInit,
  ) => WebSocket;
  const socket = new WebSocketCtor(wsUrl, {
    protocols: [options?.protocol ?? LOCAL_CHANNEL_PROTOCOL],
    headers,
  });
  socket.binaryType = "arraybuffer";

  const messages = new Set<FrameListener>();
  const closures = new Set<CloseListener>();
  let failure: Error | undefined;

  function close(reason?: unknown): void {
    if (failure) return;
    failure = reason instanceof Error ? reason : new Error("Loopback channel closed.");
    for (const listener of closures) listener(failure);
    closures.clear();
    messages.clear();
    try {
      socket.close();
    } catch {
      // Socket already closing or closed.
    }
  }

  const opened = await new Promise<boolean>((resolve) => {
    socket.addEventListener("open", () => resolve(true), { once: true });
    socket.addEventListener("error", () => resolve(false), { once: true });
    socket.addEventListener("close", () => resolve(false), { once: true });
  });
  if (!opened) {
    close();
    return { status: 403 };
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

  const carrier: Carrier = {
    maxFrameSize: 65_536,
    async open() {
      if (failure) throw failure;
    },
    async writable() {
      if (failure) throw failure;
    },
    async send(bytes) {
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

  return { status: 200, carrier };
}

function wrapProtoFilesSession(session: Session, closeSession: boolean): TestFilesChannel {
  let endReason: FilesChannelEndReason | undefined;
  let resolved = false;
  let resolveEnded!: (reason: FilesChannelEndReason | "closed") => void;
  const ended = new Promise<FilesChannelEndReason | "closed">((resolve) => {
    resolveEnded = resolve;
  });

  function finish(): void {
    if (resolved) return;
    resolved = true;
    resolveEnded(endReason ?? "closed");
  }

  void session.closed.then(finish, finish);

  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  const client = createFilesClient({
    rpc,
    onEnd(reason) {
      endReason = reason;
    },
  });

  return {
    client,
    ended,
    close() {
      client.dispose();
      rpc.dispose();
      if (closeSession) session.close();
      finish();
    },
  };
}

/**
 * Open a Protobuf `FilesService` channel directly over the Rust daemon's local Unix socket mux
 * (matching Desktop's Unix socket architecture under ADR-0072).
 */
export async function openProtoUnixFilesChannel(
  stateDirectory: string,
): Promise<{ status: number; channel?: TestFilesChannel }> {
  const local = await connectProtoLocalDaemon(stateDirectory);
  try {
    await local.rpc.unary(FilesService.method.filesHello, {});
  } catch {
    local.close();
    return { status: 403 };
  }
  const channel = wrapProtoFilesSession(local.session, true);
  return {
    status: 200,
    channel: {
      client: channel.client,
      ended: channel.ended,
      close() {
        channel.close();
        local.close();
      },
    },
  };
}

/**
 * Register SIGO-844 Files Protobuf channel openers (loopback WebSocket mux + Relay Noise NK mux)
 * on `defaultProtoBackendRegistry` (see `docs/agents/proto-test-helpers.md`).
 */
export function registerProtoFilesChannels(registry: ProtoBackendRegistry): void {
  registry.setFilesChannelOpeners({
    async loopback(origin, cookie, rawOptions) {
      const options = rawOptions as LoopbackFilesOptions | undefined;
      let wireCookie = cookie;
      const encodedStateDir = decodeProtoOwnerCookie(cookie);
      if (encodedStateDir) {
        wireCookie = await redeemProtoLocalOwnerCookie(encodedStateDir, origin);
      }

      const upgraded = await openNodeLoopbackWsCarrier(origin, wireCookie, options);
      if (upgraded.status !== 200 || !upgraded.carrier) {
        return { status: upgraded.status };
      }

      const session = await openLocalSession(upgraded.carrier, "initiator");
      const probeRpc = createDaemonRpcClient(session, { acceptServerStreams: false });
      try {
        await probeRpc.unary(FilesService.method.filesHello, {});
      } catch (error) {
        probeRpc.dispose();
        session.close();
        if (isDaemonRpcError(error) && error.status === StatusCode.UNAUTHENTICATED) {
          return { status: 401 };
        }
        return { status: 403 };
      }
      probeRpc.dispose();
      return { status: 200, channel: wrapProtoFilesSession(session, true) };
    },

    async relay(_target, _device, rawSession) {
      if (!isSession(rawSession)) {
        return { status: 401 };
      }
      const probeRpc = createDaemonRpcClient(rawSession, { acceptServerStreams: false });
      try {
        await probeRpc.unary(FilesService.method.filesHello, {}, { deadlineMs: 10_000 });
      } catch (error) {
        probeRpc.dispose();
        if (isDaemonRpcError(error)) {
          if (error.status === StatusCode.UNAUTHENTICATED) return { status: 401 };
          if (error.status === StatusCode.PERMISSION_DENIED) return { status: 403 };
        }
        return { status: 401 };
      }
      probeRpc.dispose();
      return { status: 200, channel: wrapProtoFilesSession(rawSession, false) };
    },
  });
}
