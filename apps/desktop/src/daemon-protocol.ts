import { environmentHello } from "@sigo/environment/contract";
import {
  LOCAL_CHANNEL_FRAME_BYTES,
  LOCAL_CHANNEL_PATH,
  LOCAL_CHANNEL_PROTOCOL,
} from "@sigo/relay/contract";
import type { Carrier } from "@sigo/secure-channel";

// Replaced at build time by tsdown from `VITE_SIGO_DAEMON_PROTOCOL` (defaults to "orpc").
declare const __SIGO_DAEMON_PROTOCOL__: string | undefined;

export type DaemonProtocol = "orpc" | "proto";

export type DesktopProtoCarrierFactory = (
  owner: { origin: URL; cookie: string },
  signal: AbortSignal,
) => Carrier | Promise<Carrier>;

/** Resolve the build-time daemon protocol for Desktop (defaults to `"orpc"`). */
export function daemonProtocol(): DaemonProtocol {
  return typeof __SIGO_DAEMON_PROTOCOL__ === "string" && __SIGO_DAEMON_PROTOCOL__ === "proto"
    ? "proto"
    : "orpc";
}

type NodeWebSocketCtor = new (
  url: string | URL,
  options: { protocols: string[]; headers: Record<string, string> },
) => WebSocket;

export function createDesktopLoopbackCarrier(
  owner: { origin: URL; cookie: string },
  signal: AbortSignal,
): Carrier {
  signal.throwIfAborted();
  const url = new URL(LOCAL_CHANNEL_PATH, owner.origin);
  url.protocol = owner.origin.protocol === "https:" ? "wss:" : "ws:";
  const Socket = WebSocket as unknown as NodeWebSocketCtor;
  const socket = new Socket(url, {
    protocols: [LOCAL_CHANNEL_PROTOCOL],
    headers: { Origin: owner.origin.origin, Cookie: owner.cookie },
  });
  socket.binaryType = "arraybuffer";

  const messageListeners = new Set<(bytes: Uint8Array<ArrayBuffer>) => void>();
  const closeListeners = new Set<(reason?: unknown) => void>();
  let closed: Error | undefined;

  function close(reason?: unknown) {
    if (closed) return;
    closed = reason instanceof Error ? reason : new Error("Desktop loopback channel closed.");
    signal.removeEventListener("abort", onAbort);
    for (const listener of closeListeners) listener(closed);
    closeListeners.clear();
    messageListeners.clear();
    socket.close();
  }
  function onAbort() {
    close(signal.reason);
  }
  signal.addEventListener("abort", onAbort, { once: true });

  const ready = new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener(
      "close",
      () => reject(new Error("Desktop loopback channel closed before open.")),
      { once: true },
    );
  });
  void ready.catch(() => {});

  socket.addEventListener("message", ({ data }: { data: unknown }) => {
    if (closed) return;
    if (
      !(data instanceof ArrayBuffer) ||
      data.byteLength === 0 ||
      data.byteLength > LOCAL_CHANNEL_FRAME_BYTES
    ) {
      close(new Error("Invalid Desktop loopback channel frame."));
      return;
    }
    const bytes = new Uint8Array(data);
    for (const listener of messageListeners) listener(bytes);
  });
  socket.addEventListener("close", () => close(), { once: true });

  return {
    maxFrameSize: LOCAL_CHANNEL_FRAME_BYTES,
    async open() {
      if (closed) throw closed;
      await ready;
      if (closed) throw closed;
    },
    async writable() {
      if (closed) throw closed;
      await ready;
      while (socket.readyState === 1 && socket.bufferedAmount > 4 * LOCAL_CHANNEL_FRAME_BYTES) {
        await new Promise<void>((resolve) => setTimeout(resolve, 4));
      }
      if (closed) throw closed;
    },
    async send(bytes) {
      if (closed) throw closed;
      if (bytes.byteLength === 0 || bytes.byteLength > LOCAL_CHANNEL_FRAME_BYTES) {
        throw new Error("Invalid Desktop loopback channel frame length.");
      }
      await ready;
      if (closed) throw closed;
      socket.send(bytes);
    },
    close,
    onClose(listener) {
      if (closed) listener(closed);
      else closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    onMessage(listener) {
      messageListeners.add(listener);
      return () => messageListeners.delete(listener);
    },
  };
}

/** Negotiate `EnvironmentService.Hello` over local mux for Desktop `"proto"` builds. */
export async function negotiateDesktopProtoHello(
  owner: { origin: URL; cookie: string },
  appVersion: string,
  signal: AbortSignal,
  openCarrier: DesktopProtoCarrierFactory = createDesktopLoopbackCarrier,
): Promise<void> {
  const { requestProtoEnvironmentHello } = await import("@sigo/environment/proto-hello");
  await requestProtoEnvironmentHello(
    (active) => openCarrier(owner, active),
    environmentHello(appVersion),
    signal,
  );
}
