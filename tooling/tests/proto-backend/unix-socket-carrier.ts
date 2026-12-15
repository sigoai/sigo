import net from "node:net";

import type { Carrier } from "../../../packages/secure-channel/src/index.ts";
import { MAX_SECURE_CHANNEL_FRAME } from "../../../packages/secure-channel/src/limits.ts";

export interface UnixSocketCarrierOptions {
  readonly maxFrameSize?: number;
  readonly connectTimeoutMs?: number;
}

/**
 * Wrap a connected (or connecting) Node Unix domain socket with the 4-byte big-endian
 * length-prefixed framing used by Rust `sigo_channel::carrier::unix_stream_carrier`.
 */
function buildSocketCarrier(
  socket: net.Socket,
  alreadyConnected: boolean,
  options: UnixSocketCarrierOptions = {},
): Carrier {
  const maxFrameSize = Math.min(
    options.maxFrameSize ?? MAX_SECURE_CHANNEL_FRAME,
    MAX_SECURE_CHANNEL_FRAME,
  );
  if (!Number.isSafeInteger(maxFrameSize) || maxFrameSize < 64) {
    throw new Error(`Invalid Unix socket carrier maxFrameSize: ${maxFrameSize}`);
  }

  let opened = alreadyConnected;
  let closed = false;
  let closeReason: Error | undefined;
  let onMessageListener: ((bytes: Uint8Array<ArrayBuffer>) => void) | undefined;
  let onCloseListener: ((reason?: unknown) => void) | undefined;
  let pending: Buffer = Buffer.alloc(0);
  let openPromise: Promise<void> | undefined;

  function failAndClose(reason?: unknown): void {
    if (closed) return;
    closed = true;
    closeReason = reason instanceof Error ? reason : new Error(String(reason ?? "Carrier closed."));
    pending = Buffer.alloc(0);
    if (!socket.destroyed) socket.destroy();
    onCloseListener?.(closeReason);
  }

  function drainPendingFrames(): void {
    while (!closed && pending.length >= 4) {
      const length = pending.readUInt32BE(0);
      if (length === 0 || length > maxFrameSize) {
        failAndClose(new Error(`Unix socket carrier frame length out of bounds: ${length}`));
        return;
      }
      if (pending.length < 4 + length) return;
      const frame = new Uint8Array(length);
      frame.set(pending.subarray(4, 4 + length));
      pending = pending.subarray(4 + length);
      onMessageListener?.(frame);
    }
  }

  socket.on("data", (chunk: Buffer) => {
    if (closed) return;
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    drainPendingFrames();
  });
  socket.on("error", (error) => {
    failAndClose(error);
  });
  socket.on("end", () => {
    failAndClose(new Error("Unix socket carrier peer closed."));
  });
  socket.on("close", () => {
    failAndClose(new Error("Unix socket carrier closed."));
  });

  function ensureOpen(): Promise<void> {
    if (closed) return Promise.reject(closeReason ?? new Error("Unix socket carrier closed."));
    if (opened) return Promise.resolve();
    if (openPromise) return openPromise;
    openPromise = new Promise<void>((resolve, reject) => {
      const timeoutMs = options.connectTimeoutMs ?? 5_000;
      const timer = setTimeout(() => {
        const timeoutError = new Error(
          `Timed out connecting to Unix socket carrier after ${timeoutMs} ms.`,
        );
        failAndClose(timeoutError);
        reject(timeoutError);
      }, timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        socket.off("connect", onConnect);
        socket.off("error", onError);
        socket.off("close", onClose);
      };
      const onConnect = () => {
        cleanup();
        opened = true;
        resolve();
      };
      const onError = (error: Error) => {
        cleanup();
        reject(error);
      };
      const onClose = () => {
        cleanup();
        reject(closeReason ?? new Error("Unix socket closed before connect."));
      };
      socket.once("connect", onConnect);
      socket.once("error", onError);
      socket.once("close", onClose);
    });
    return openPromise;
  }

  return {
    maxFrameSize,
    open: ensureOpen,
    async writable() {
      await ensureOpen();
      if (closed) throw closeReason ?? new Error("Unix socket carrier closed.");
      if (socket.writableNeedDrain) {
        await new Promise<void>((resolve, reject) => {
          const cleanup = () => {
            socket.off("drain", onDrain);
            socket.off("error", onErr);
            socket.off("close", onClosed);
          };
          const onDrain = () => {
            cleanup();
            resolve();
          };
          const onErr = (error: Error) => {
            cleanup();
            reject(error);
          };
          const onClosed = () => {
            cleanup();
            reject(closeReason ?? new Error("Unix socket closed while draining."));
          };
          socket.once("drain", onDrain);
          socket.once("error", onErr);
          socket.once("close", onClosed);
        });
      }
    },
    async send(bytes) {
      await ensureOpen();
      if (closed) throw closeReason ?? new Error("Unix socket carrier closed.");
      if (bytes.length === 0 || bytes.length > maxFrameSize) {
        throw new Error(`Invalid Unix socket carrier frame length: ${bytes.length}`);
      }
      const wire = Buffer.allocUnsafe(4 + bytes.length);
      wire.writeUInt32BE(bytes.length, 0);
      wire.set(bytes, 4);
      await new Promise<void>((resolve, reject) => {
        socket.write(wire, (error) => {
          if (error) {
            failAndClose(error);
            reject(error);
          } else {
            resolve();
          }
        });
      });
    },
    onMessage(listener) {
      onMessageListener = listener;
      if (pending.length > 0) drainPendingFrames();
      return () => {
        if (onMessageListener === listener) onMessageListener = undefined;
      };
    },
    onClose(listener) {
      onCloseListener = listener;
      if (closed) listener(closeReason);
      return () => {
        if (onCloseListener === listener) onCloseListener = undefined;
      };
    },
    close(reason) {
      failAndClose(reason);
    },
  };
}

/** Connect a client-side 4-byte BE length-prefixed `Carrier` to a local Unix socket path. */
export function createUnixSocketCarrier(
  socketPath: string,
  options?: UnixSocketCarrierOptions,
): Carrier {
  const socket = net.createConnection(socketPath);
  return buildSocketCarrier(socket, false, options);
}

/** Adapt an already-accepted server `net.Socket` into a 4-byte BE length-prefixed `Carrier`. */
export function attachUnixSocketCarrier(
  socket: net.Socket,
  options?: UnixSocketCarrierOptions,
): Carrier {
  return buildSocketCarrier(socket, true, options);
}
