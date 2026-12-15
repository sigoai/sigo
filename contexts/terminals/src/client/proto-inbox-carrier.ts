import {
  LOCAL_CHANNEL_FRAME_BYTES,
  LOCAL_CHANNEL_PATH,
  LOCAL_CHANNEL_PROTOCOL,
} from "@sigo/relay/contract";
import type { Carrier } from "@sigo/secure-channel";

/**
 * Browser WebSocket loopback `Carrier` targeting `/api/channel/local` with optional
 * `?early=inbox` query parameter to trigger zero-RTT server-initiated early subscribe.
 */
export function createProtoLoopbackInboxCarrier(
  origin: URL,
  signal: AbortSignal,
  early = true,
): Carrier {
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) ||
    (origin.protocol !== "https:" && origin.protocol !== "http:") ||
    origin.username ||
    origin.password
  ) {
    throw new Error("The Local owner carrier requires a loopback origin.");
  }
  signal.throwIfAborted();
  const url = new URL(early ? `${LOCAL_CHANNEL_PATH}?early=inbox` : LOCAL_CHANNEL_PATH, origin);
  url.protocol = origin.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url, LOCAL_CHANNEL_PROTOCOL);
  socket.binaryType = "arraybuffer";

  const messages = new Set<Parameters<Carrier["onMessage"]>[0]>();
  const closures = new Set<(reason?: Error) => void>();
  let failure: Error | undefined;

  function close(reason?: unknown): void {
    if (failure) return;
    failure = reason instanceof Error ? reason : new Error("Loopback channel closed.");
    signal.removeEventListener("abort", onAbort);
    for (const listener of closures) listener(failure);
    closures.clear();
    messages.clear();
    try {
      socket.close();
    } catch {
      // Socket already closing or closed.
    }
  }

  function onAbort(): void {
    close(signal.reason ?? new Error("Loopback channel aborted."));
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
  signal.addEventListener("abort", onAbort, { once: true });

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
      while (socket.readyState === 1 && socket.bufferedAmount > 4 * LOCAL_CHANNEL_FRAME_BYTES) {
        await new Promise<void>((resolve) => setTimeout(resolve, 4));
      }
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
