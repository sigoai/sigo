import { once } from "node:events";
import { createConnection, type Socket } from "node:net";

const HEADER_BYTES = 9;
const FRAME_DATA = 0;

function encodeFrame(channel: number, kind: number, data: Buffer): Buffer {
  const message = Buffer.allocUnsafe(HEADER_BYTES + data.length);
  message.writeUInt32LE(channel, 0);
  message.writeUInt8(kind, 4);
  message.writeUInt32LE(data.length, 5);
  data.copy(message, HEADER_BYTES);
  return message;
}

export interface FramedCoreViewer {
  readonly sizeControl: boolean;
  attachTerminal(params: {
    address: string;
    cols: number;
    rows: number;
    observe: boolean;
    resizeNotifications: boolean;
  }): Promise<{ nextFrame(): Promise<Buffer> }>;
  close(): void;
}

/**
 * Minimal framed JSON-RPC client for real-core Terminal Peek tests (replaces `@sigo/hc-rpc`
 * after ADR-0072 cutover without importing any daemon server code).
 */
export async function connectFramedCoreViewer(socketPath: string): Promise<FramedCoreViewer> {
  const socket: Socket = createConnection(socketPath);
  await once(socket, "connect");

  // Perform line-delimited `hello` requesting framed mode.
  const helloReply = await new Promise<Record<string, unknown>>((resolve, reject) => {
    let buffer = "";
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      const line = buffer.slice(0, newline);
      const rest = buffer.slice(newline + 1);
      cleanup();
      if (rest.length > 0) socket.unshift(Buffer.from(rest, "utf8"));
      try {
        resolve(JSON.parse(line) as Record<string, unknown>);
      } catch (error) {
        reject(error);
      }
    };
    const cleanup = () => {
      socket.off("data", onData);
      socket.off("error", onError);
    };
    socket.on("data", onData);
    socket.on("error", onError);
    socket.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "hello",
        params: { generation: 1, framed: true },
      }) + "\n",
    );
  });

  const result = (helloReply["result"] ?? {}) as Record<string, unknown>;
  if (result["framed"] !== true) {
    socket.destroy();
    throw new Error("Core did not accept framed mode.");
  }
  const features = Array.isArray(result["features"]) ? result["features"] : [];
  const sizeControl = features.includes("size_control") || Boolean(result["size_control"]);

  let nextId = 2;
  let pending: Buffer = Buffer.alloc(0);
  const rpcWaiters = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  const channelQueues = new Map<number, Buffer[]>();
  const channelWaiters = new Map<number, ((frame: Buffer) => void)[]>();

  socket.on("data", (chunk: Buffer) => {
    pending = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length >= HEADER_BYTES) {
      const channel = pending.readUInt32LE(0);
      const kind = pending.readUInt8(4);
      const length = pending.readUInt32LE(5);
      if (pending.length < HEADER_BYTES + length) break;
      const payload = Buffer.from(pending.subarray(HEADER_BYTES, HEADER_BYTES + length));
      pending = pending.subarray(HEADER_BYTES + length);
      if (channel === 0 && kind === FRAME_DATA) {
        const message = JSON.parse(payload.toString("utf8")) as {
          id?: number;
          result?: unknown;
          error?: { message?: string };
        };
        if (typeof message.id === "number") {
          const waiter = rpcWaiters.get(message.id);
          if (waiter) {
            rpcWaiters.delete(message.id);
            if (message.error) waiter.reject(new Error(message.error.message ?? "Core RPC error"));
            else waiter.resolve(message.result);
          }
        }
      } else if (channel > 0) {
        const waiters = channelWaiters.get(channel);
        const nextWaiter = waiters?.shift();
        if (nextWaiter) {
          nextWaiter(payload);
        } else {
          const queue = channelQueues.get(channel) ?? [];
          queue.push(payload);
          channelQueues.set(channel, queue);
        }
      }
    }
  });

  socket.on("close", () => {
    for (const waiter of rpcWaiters.values()) waiter.reject(new Error("Core socket closed."));
    rpcWaiters.clear();
  });

  const call = (method: string, params: Record<string, unknown>) =>
    new Promise<unknown>((resolve, reject) => {
      const id = nextId++;
      rpcWaiters.set(id, { resolve, reject });
      const payload = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, method, params }), "utf8");
      socket.write(encodeFrame(0, FRAME_DATA, payload));
    });

  return {
    sizeControl,
    async attachTerminal(params) {
      const reply = (await call("terminal.attach", {
        address: params.address,
        cols: params.cols,
        rows: params.rows,
        observe: params.observe,
        resize_notifications: params.resizeNotifications,
      })) as { channel?: number };
      const channel = reply.channel;
      if (typeof channel !== "number") throw new Error("Missing channel id in terminal.attach");
      return {
        nextFrame() {
          const queued = channelQueues.get(channel)?.shift();
          if (queued) return Promise.resolve(queued);
          return new Promise<Buffer>((resolve) => {
            const waiters = channelWaiters.get(channel) ?? [];
            waiters.push(resolve);
            channelWaiters.set(channel, waiters);
          });
        },
      };
    },
    close() {
      socket.destroy();
    },
  };
}
