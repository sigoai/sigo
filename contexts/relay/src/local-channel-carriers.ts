import { openLocalSession, type Carrier } from "@sigo/secure-channel";

import type { ConnectedChannel } from "./channel-manager.ts";
import {
  LOCAL_CHANNEL_FRAME_BYTES,
  LOCAL_CHANNEL_PATH,
  LOCAL_CHANNEL_PROTOCOL,
} from "./contract.ts";

type Bytes = Parameters<Carrier["send"]>[0];
type FrameListener = Parameters<Carrier["onMessage"]>[0];
type CloseListener = Parameters<Carrier["onClose"]>[0];

/** Carry the same mux frames on an already authenticated Local owner connection. */
export async function openLocalChannel(carrier: Carrier): Promise<ConnectedChannel> {
  return { session: await openLocalSession(carrier, "initiator"), earlyAccepted: false };
}

export function createLoopbackChannelCarrier(origin: URL, signal: AbortSignal): Carrier {
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) ||
    (origin.protocol !== "https:" && origin.protocol !== "http:") ||
    origin.username ||
    origin.password
  )
    throw new Error("The Local owner carrier requires a loopback origin.");
  signal.throwIfAborted();
  const url = new URL(LOCAL_CHANNEL_PATH, origin);
  url.protocol = origin.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url, LOCAL_CHANNEL_PROTOCOL);
  socket.binaryType = "arraybuffer";
  const ready = new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("close", () => reject(new Error("Loopback channel closed.")), {
      once: true,
    });
  });
  void ready.catch(() => {});
  const carrier = localCarrier({
    ready,
    signal,
    async writable() {
      while (socket.readyState === 1 && socket.bufferedAmount > 4 * LOCAL_CHANNEL_FRAME_BYTES)
        await new Promise<void>((resolve) => setTimeout(resolve, 4));
    },
    close: () => socket.close(),
    send: (bytes) => socket.send(bytes),
  });
  socket.addEventListener("message", ({ data }: { data: unknown }) => carrier.receive(data));
  socket.addEventListener("close", () => carrier.close(), { once: true });
  return carrier;
}

/** Only pass a port transferred by the trusted Local owner IPC path. */
export function createLocalPortChannelCarrier(port: MessagePort, signal: AbortSignal): Carrier {
  const carrier = localCarrier({
    ready: Promise.resolve(),
    signal,
    writable: () => Promise.resolve(),
    send(bytes) {
      // The Electron utility-process endpoint understands cloned Uint8Array frames.
      port.postMessage(bytes);
    },
    close() {
      port.postMessage(null);
      port.close();
    },
  });
  port.addEventListener("message", ({ data }: { data: unknown }) => {
    if (data === null) carrier.close();
    else if (
      ArrayBuffer.isView(data) &&
      Object.prototype.toString.call(data) === "[object Uint8Array]" &&
      data.byteLength > 0 &&
      data.byteLength <= LOCAL_CHANNEL_FRAME_BYTES
    ) {
      carrier.receive(new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice().buffer);
    } else carrier.close(new Error("Invalid Local channel port frame."));
  });
  port.addEventListener("close", () => carrier.close(), { once: true });
  return {
    ...carrier,
    async open() {
      port.start();
      await carrier.open();
    },
  };
}

interface LocalLink {
  readonly ready: Promise<void>;
  readonly signal: AbortSignal;
  writable(): Promise<void>;
  close(): void;
  send(bytes: Bytes): void;
}

function localCarrier(link: LocalLink): Carrier & { receive(data: unknown): void } {
  const messages = new Set<FrameListener>();
  const closures = new Set<CloseListener>();
  let failure: Error | undefined;

  function close(reason?: unknown) {
    if (failure) return;
    failure = reason instanceof Error ? reason : new Error("Local channel closed.");
    link.signal.removeEventListener("abort", abort);
    for (const listener of closures) listener(failure);
    closures.clear();
    messages.clear();
    link.close();
  }
  function abort() {
    close(link.signal.reason);
  }
  link.signal.addEventListener("abort", abort, { once: true });
  if (link.signal.aborted) abort();

  async function open() {
    if (failure) throw failure;
    await link.ready;
    if (failure) throw failure;
  }
  async function writable() {
    await open();
    await link.writable();
    if (failure) throw failure;
  }
  return {
    maxFrameSize: LOCAL_CHANNEL_FRAME_BYTES,
    open,
    writable,
    async send(bytes) {
      if (!bytes.length || bytes.length > LOCAL_CHANNEL_FRAME_BYTES)
        throw new Error("Invalid Local channel frame length.");
      await writable();
      if (failure) throw failure;
      link.send(bytes);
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
    receive(data) {
      if (failure) return;
      if (
        !(data instanceof ArrayBuffer) ||
        !data.byteLength ||
        data.byteLength > LOCAL_CHANNEL_FRAME_BYTES
      ) {
        close(new Error("Invalid Local channel frame."));
        return;
      }
      const bytes = new Uint8Array(data);
      for (const listener of messages) listener(bytes);
    },
  };
}
