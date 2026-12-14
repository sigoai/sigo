import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";

import type { Carrier } from "@sigo/secure-channel";
import { MAX_SECURE_CHANNEL_FRAME } from "@sigo/secure-channel/limits";
import { z } from "zod";

const MAX_CONNECTIONS = 128;
const MAX_PENDING_FRAMES = 32;
const MAX_PENDING_BYTES = 512 * 1024;
const SETUP_TIMEOUT_MS = 5_000;
const READY = Uint8Array.of(1);
const noop = () => {};

export const relayChannelBridgeSchema: z.ZodObject<{
  path: z.ZodString;
  token: z.ZodString;
}> = z.object({
  path: z.string().regex(/^\/tmp\/sigo-relay-[a-zA-Z0-9]+\/carrier\.sock$/),
  token: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
});

export type RelayChannelBridgeAddress = z.infer<typeof relayChannelBridgeSchema>;

interface Bridge {
  address: RelayChannelBridgeAddress;
  publish(): void;
  stop(): Promise<void>;
}

function socketCarrier(socket: Socket, connected: Promise<void>): Carrier {
  const lifetime = new AbortController();
  const closeListeners = new Set<(reason?: unknown) => void>();
  let messageListener: ((frame: Uint8Array<ArrayBuffer>) => void) | undefined;
  let incoming: Buffer = Buffer.alloc(0);
  function close(reason?: unknown) {
    if (lifetime.signal.aborted) return;
    lifetime.abort(reason);
    incoming = Buffer.alloc(0);
    socket.destroy();
    for (const listener of closeListeners) listener(lifetime.signal.reason);
    closeListeners.clear();
  }
  socket.on("error", close);
  socket.once("close", () => close());
  socket.on("data", (chunk: Buffer) => {
    if (incoming.length + chunk.length > MAX_PENDING_BYTES) return close();
    incoming = incoming.length === 0 ? chunk : Buffer.concat([incoming, chunk]);
    while (incoming.length >= 4) {
      const size = incoming.readUInt32BE(0);
      if (size === 0 || size > MAX_SECURE_CHANNEL_FRAME) return close();
      if (incoming.length < 4 + size) return;
      const frame = Uint8Array.from(incoming.subarray(4, 4 + size));
      incoming = incoming.subarray(4 + size);
      if (!messageListener) return close();
      messageListener(frame);
      if (lifetime.signal.aborted) return;
    }
  });
  return {
    maxFrameSize: MAX_SECURE_CHANNEL_FRAME,
    open: () => connected,
    async writable() {
      await connected;
      lifetime.signal.throwIfAborted();
    },
    async send(frame) {
      await connected;
      lifetime.signal.throwIfAborted();
      if (frame.length === 0 || frame.length > MAX_SECURE_CHANNEL_FRAME)
        throw new Error("Invalid private carrier frame.");
      const encoded = Buffer.allocUnsafe(4 + frame.length);
      encoded.writeUInt32BE(frame.length, 0);
      encoded.set(frame, 4);
      await new Promise<void>((resolve, reject) => {
        const stop = () => reject(lifetime.signal.reason);
        lifetime.signal.addEventListener("abort", stop, { once: true });
        socket.write(encoded, (error) => {
          lifetime.signal.removeEventListener("abort", stop);
          if (error) reject(error);
          else resolve();
        });
      });
    },
    onMessage(listener) {
      messageListener = listener;
      return () => {
        if (messageListener === listener) messageListener = undefined;
      };
    },
    onClose(listener) {
      if (lifetime.signal.aborted) listener(lifetime.signal.reason);
      else closeListeners.add(listener);
      return () => {
        closeListeners.delete(listener);
      };
    },
    close,
  };
}

async function firstFrame(carrier: Carrier, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  signal.throwIfAborted();
  let stop = noop;
  let unwatch = noop;
  const timeout = () => carrier.close(signal.reason);
  try {
    return await new Promise((resolve, reject) => {
      stop = carrier.onMessage((frame) => {
        stop();
        resolve(frame);
      });
      unwatch = carrier.onClose(reject);
      signal.addEventListener("abort", timeout, { once: true });
    });
  } finally {
    stop();
    unwatch();
    signal.removeEventListener("abort", timeout);
  }
}

export async function listenRelayChannelBridge(
  accept: (carrier: Carrier, signal: AbortSignal) => Promise<void>,
  signal: AbortSignal,
): Promise<Bridge> {
  signal.throwIfAborted();
  const directory = await mkdtemp("/tmp/sigo-relay-");
  const path = join(directory, "carrier.sock");
  const token = randomBytes(32);
  const sockets = new Set<Socket>();
  let publish!: () => void;
  const published = new Promise<void>((resolve) => {
    publish = resolve;
  });
  const server = createServer((socket) => {
    if (signal.aborted || sockets.size >= MAX_CONNECTIONS) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    const carrier = socketCarrier(socket, Promise.resolve());
    void (async () => {
      const timeout = AbortSignal.timeout(SETUP_TIMEOUT_MS);
      const lifetime = new AbortController();
      const detach = carrier.onClose((reason) => lifetime.abort(reason));
      try {
        const supplied = await firstFrame(carrier, timeout);
        if (supplied.length !== token.length || !timingSafeEqual(token, supplied))
          throw new Error("Invalid Relay worker identity.");
        await Promise.race([
          published,
          new Promise<never>((_resolve, reject) => {
            const setup = AbortSignal.any([signal, timeout, lifetime.signal]);
            if (setup.aborted) reject(setup.reason);
            else setup.addEventListener("abort", () => reject(setup.reason), { once: true });
          }),
        ]);
        lifetime.signal.throwIfAborted();
        signal.throwIfAborted();
        // Queue readiness first and install the responder listeners before it reaches the worker.
        const ready = carrier.send(READY);
        const accepted = accept(carrier, AbortSignal.any([signal, lifetime.signal]));
        await Promise.all([ready, accepted]);
      } finally {
        detach();
      }
    })()
      .catch((error: unknown) => carrier.close(error))
      .finally(() => carrier.close());
  });

  let stopping: Promise<void> | undefined;
  function stop() {
    stopping ??= (async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(directory, { recursive: true, force: true });
    })();
    return stopping;
  }
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, resolve);
    });
    await chmod(path, 0o600);
    signal.throwIfAborted();
  } catch (error) {
    await stop();
    throw error;
  }
  signal.addEventListener(
    "abort",
    () => {
      void stop().catch(() => undefined);
    },
    { once: true },
  );
  return { address: { path, token: token.toString("base64url") }, publish, stop };
}

function forward(from: Carrier, to: Carrier, close: (reason?: unknown) => void): () => void {
  let pending = Promise.resolve();
  let frames = 0;
  let bytes = 0;
  return from.onMessage((frame) => {
    frames++;
    bytes += frame.length;
    if (frames > MAX_PENDING_FRAMES || bytes > MAX_PENDING_BYTES)
      return close(new Error("Relay worker carrier backpressure limit exceeded."));
    pending = pending.then(async () => {
      await to.writable();
      await to.send(frame);
      frames--;
      bytes -= frame.length;
    });
    void pending.catch(close);
  });
}

/** Forward full encrypted frames through the private supervisor socket. */
export async function forwardRelayChannel(
  address: RelayChannelBridgeAddress,
  remote: Carrier,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) {
    remote.close(signal.reason);
    return;
  }
  const socket = createConnection(address.path);
  const connected = new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
    socket.once("close", () => reject(new Error("Relay bridge socket closed.")));
  });
  const local = socketCarrier(socket, connected);
  const lifetime = new AbortController();
  const close = (reason?: unknown) => {
    if (lifetime.signal.aborted) return;
    lifetime.abort(reason);
    remote.close(reason);
    local.close(reason);
  };
  const closed = new Promise<void>((resolve) => {
    lifetime.signal.addEventListener("abort", () => resolve(), { once: true });
  });
  const stopRemote = remote.onClose(close);
  const stopLocal = local.onClose(close);
  const abort = () => close(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  let detachInbound = noop;
  let detachOutbound = noop;
  try {
    const ready = firstFrame(local, AbortSignal.timeout(SETUP_TIMEOUT_MS));
    const [frame] = await Promise.all([ready, local.send(Buffer.from(address.token, "base64url"))]);
    if (frame.length !== 1 || frame[0] !== READY[0]) throw new Error("Invalid Relay bridge reply.");
    detachInbound = forward(remote, local, close);
    detachOutbound = forward(local, remote, close);
    await Promise.race([remote.open(), closed]);
    await closed;
  } catch (error) {
    close(error);
  } finally {
    detachInbound();
    detachOutbound();
    stopRemote();
    stopLocal();
    signal.removeEventListener("abort", abort);
  }
}
