import { createConnection, type Socket } from "node:net";

import { LOCAL_CHANNEL_FRAME_BYTES } from "@sigo/relay/contract";
import type { Carrier } from "@sigo/secure-channel";

import { inspectNativeDaemonSocket } from "./unix-socket-path.ts";

export interface UnixSocketCarrierOptions {
  /** Maximum frame payload bytes (inclusive, clamped to `LOCAL_CHANNEL_FRAME_BYTES`). */
  readonly maxFrameSize?: number;
}

/**
 * Node `net.Socket` frame carrier speaking 4-byte big-endian length-prefixed framing matching
 * `crates/sigo-channel/src/carrier.rs::unix_stream_carrier` (plaintext local mux, no Noise).
 */
export function createUnixSocketCarrier(
  target: string | Socket,
  signal: AbortSignal,
  options: UnixSocketCarrierOptions = {},
): Carrier {
  signal.throwIfAborted();
  const maxFrameSize = Math.min(
    options.maxFrameSize ?? LOCAL_CHANNEL_FRAME_BYTES,
    LOCAL_CHANNEL_FRAME_BYTES,
  );
  if (!Number.isSafeInteger(maxFrameSize) || maxFrameSize < 64) {
    throw new Error("Invalid Unix socket carrier frame size.");
  }

  const isExistingSocket = typeof target !== "string";
  const socket = isExistingSocket ? target : createConnection({ path: target });
  // Pause inbound reads until `open()` runs so callers can attach `onMessage` listeners first.
  socket.pause();

  const messageListeners = new Set<(bytes: Uint8Array<ArrayBuffer>) => void>();
  const closeListeners = new Set<(reason?: unknown) => void>();
  const drainWaiters = new Set<() => void>();
  let closed: Error | undefined;
  let pending: Buffer = Buffer.alloc(0);

  function releaseDrain() {
    for (const wake of drainWaiters) wake();
    drainWaiters.clear();
  }

  function close(reason?: unknown) {
    if (closed) return;
    closed = reason instanceof Error ? reason : new Error("Desktop Unix socket channel closed.");
    signal.removeEventListener("abort", onAbort);
    releaseDrain();
    pending = Buffer.alloc(0);
    for (const listener of closeListeners) listener(closed);
    closeListeners.clear();
    messageListeners.clear();
    if (!socket.destroyed) socket.destroy();
  }

  function onAbort() {
    close(signal.reason instanceof Error ? signal.reason : new Error("Unix socket aborted."));
  }
  signal.addEventListener("abort", onAbort, { once: true });

  const connected = isExistingSocket
    ? socket.destroyed
      ? Promise.reject(new Error("Unix socket already destroyed."))
      : Promise.resolve()
    : new Promise<void>((resolve, reject) => {
        const onConnect = () => {
          cleanup();
          resolve();
        };
        const onError = (error: Error) => {
          cleanup();
          reject(error);
        };
        const onClose = () => {
          cleanup();
          reject(new Error("Desktop Unix socket closed before connect."));
        };
        function cleanup() {
          socket.off("connect", onConnect);
          socket.off("error", onError);
          socket.off("close", onClose);
        }
        socket.once("connect", onConnect);
        socket.once("error", onError);
        socket.once("close", onClose);
      });
  // Avoid unhandled rejections if caller never awaits `open()` before closing.
  void connected.catch(() => {});

  socket.on("drain", releaseDrain);
  socket.on("error", (error) => close(error));
  socket.on("end", () => close(new Error("Desktop Unix socket ended by peer.")));
  socket.on("close", () => close());

  socket.on("data", (chunk: Buffer) => {
    if (closed) return;
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    let offset = 0;
    while (!closed && pending.length - offset >= 4) {
      const length = pending.readUInt32BE(offset);
      if (length === 0 || length > maxFrameSize) {
        close(new Error(`Invalid Desktop Unix socket frame length: ${length}.`));
        return;
      }
      if (pending.length - offset < 4 + length) break;
      const payload = new Uint8Array(new ArrayBuffer(length));
      payload.set(pending.subarray(offset + 4, offset + 4 + length));
      offset += 4 + length;
      for (const listener of messageListeners) listener(payload);
    }
    if (!closed && offset > 0) {
      pending = offset === pending.length ? Buffer.alloc(0) : Buffer.from(pending.subarray(offset));
    }
  });

  async function waitDrain(): Promise<void> {
    if (closed) throw closed;
    if (!socket.writableNeedDrain) return;
    await new Promise<void>((resolve) => {
      drainWaiters.add(resolve);
    });
    if (closed) throw closed;
  }

  return {
    maxFrameSize,
    async open() {
      if (closed) throw closed;
      await connected;
      if (closed) throw closed;
      socket.resume();
    },
    async writable() {
      if (closed) throw closed;
      await connected;
      await waitDrain();
    },
    async send(bytes) {
      if (closed) throw closed;
      if (bytes.byteLength === 0 || bytes.byteLength > maxFrameSize) {
        throw new Error("Invalid Desktop Unix socket frame length.");
      }
      await connected;
      if (closed) throw closed;
      const frame = new Uint8Array(4 + bytes.byteLength);
      const view = new DataView(frame.buffer, frame.byteOffset, 4);
      view.setUint32(0, bytes.byteLength, false);
      frame.set(bytes, 4);
      await new Promise<void>((resolve, reject) => {
        socket.write(frame, (error) => {
          if (error) {
            close(error);
            reject(closed ?? error);
          } else {
            resolve();
          }
        });
      });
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

/**
 * Verifies native socket permissions (including short private fallback `/tmp/sigo-<euid>/<hash>.sock`)
 * and opens a 4-byte BE framed Unix domain socket `Carrier` to the local Rust Host daemon.
 */
export function createDesktopUnixSocketCarrier(
  stateDirectory: string,
  signal: AbortSignal,
  options?: UnixSocketCarrierOptions,
): Carrier {
  signal.throwIfAborted();
  const endpoint = inspectNativeDaemonSocket(stateDirectory);
  return createUnixSocketCarrier(endpoint.path, signal, options);
}
