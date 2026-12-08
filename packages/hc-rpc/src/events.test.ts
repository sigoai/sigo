import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { CoreSessionError } from "./errors.ts";
import { encodeFrame, FRAME_KIND } from "./framing.ts";
import { CoreRpcSession, type CoreEventNotification } from "./session.ts";

let root: string;
let server: Server | undefined;
const serverSockets = new Set<Socket>();

beforeEach(() => {
  root = mkdtempSync("/tmp/sigo-hcrpc-events-");
});

afterEach(async () => {
  for (const socket of serverSockets) socket.destroy();
  serverSockets.clear();
  if (server) {
    const closing = server;
    server = undefined;
    const closed = once(closing, "close");
    closing.close();
    await closed;
  }
  rmSync(root, { recursive: true, force: true });
});

async function startFramedEventCore(socketPath: string) {
  let nextChannel = 1;
  let subscribeCount = 0;
  let activeSocket: Socket | undefined;
  let activeFramed = false;
  const closedByClient: number[] = [];
  let coalesceFirstEvent = false;
  let coalesceCloseAfterFirstEvent = false;
  let useNullChannel = false;
  let eventBeforeCloseEcho = false;

  // Matches real hc: control channel (0) carries one JSON object per frame; event channel is a line-delimited JSON byte stream ending each item with a newline.
  const sendFramed = (socket: Socket, framed: boolean, channel: number, payload: object) => {
    const json = Buffer.from(JSON.stringify(payload));
    const line = Buffer.concat([json, Buffer.from("\n")]);
    if (framed) socket.write(encodeFrame(channel, FRAME_KIND.DATA, channel === 0 ? json : line));
    else socket.write(line);
  };

  server = createServer((socket) => {
    serverSockets.add(socket);
    activeSocket = socket;
    socket.on("error", () => socket.destroy());
    socket.once("close", () => serverSockets.delete(socket));

    let framed = false;
    let buf: Buffer = Buffer.alloc(0);

    socket.on("data", (chunk: Buffer) => {
      buf = buf.length > 0 ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length > 0) {
        if (framed) {
          if (buf.length < 9) return;
          const channel = buf.readUInt32LE(0);
          const kind = buf.readUInt8(4);
          const length = buf.readUInt32LE(5);
          if (buf.length < 9 + length) return;
          const payload = buf.subarray(9, 9 + length);
          buf = buf.subarray(9 + length);
          if (kind === FRAME_KIND.CLOSE) {
            closedByClient.push(channel);
            // Real hc flushes events already queued before receiving CLOSE, then echoes CLOSE.
            if (eventBeforeCloseEcho)
              socket.write(
                encodeFrame(
                  channel,
                  FRAME_KIND.DATA,
                  Buffer.from(
                    `${JSON.stringify({ jsonrpc: "2.0", method: "heartbeat", params: {} })}\n`,
                  ),
                ),
              );
            // Echo CLOSE back just like real hc does.
            socket.write(encodeFrame(channel, FRAME_KIND.CLOSE, Buffer.alloc(0)));
            continue;
          }
          if (channel !== 0 || kind !== FRAME_KIND.DATA) continue;
          handleRpc(socket, true, JSON.parse(payload.toString()) as RpcReq);
        } else {
          const nl = buf.indexOf(10);
          if (nl < 0) return;
          const line = buf.subarray(0, nl);
          buf = buf.subarray(nl + 1);
          const req = JSON.parse(line.toString()) as RpcReq;
          if (req.method === "hello") {
            const wantFramed = (req.params as { framed?: boolean } | undefined)?.framed === true;
            sendFramed(socket, false, 0, {
              jsonrpc: "2.0",
              id: req.id,
              result: {
                generation: 1,
                framed: wantFramed,
                core: { id: "core-ev-1", name: "mac" },
              },
            });
            framed = wantFramed;
            activeFramed = wantFramed;
            continue;
          }
          handleRpc(socket, false, req);
        }
      }
    });
  });

  type RpcReq = { id: number; method: string; params?: Record<string, unknown> };

  function handleRpc(socket: Socket, framed: boolean, req: RpcReq) {
    if (req.method === "events.subscribe") {
      subscribeCount += 1;
      const channel = framed && !useNullChannel ? nextChannel++ : null;
      const replyPayload = Buffer.from(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            channel,
            seq: 10,
            terminals: [{ address: "t1", name: "shell", state: "live" }],
          },
        }),
      );
      if (coalesceFirstEvent && framed && channel !== null) {
        const eventPayload = Buffer.from(
          `${JSON.stringify({
            jsonrpc: "2.0",
            method: "event",
            params: {
              seq: 11,
              type: "title",
              terminal: "t1",
              data: { title: "same-chunk-title" },
            },
          })}\n`,
        );
        const frames = [
          encodeFrame(0, FRAME_KIND.DATA, replyPayload),
          encodeFrame(channel, FRAME_KIND.DATA, eventPayload),
        ];
        if (coalesceCloseAfterFirstEvent) {
          frames.push(encodeFrame(channel, FRAME_KIND.CLOSE, Buffer.alloc(0)));
        }
        socket.write(Buffer.concat(frames));
        return;
      }
      if (framed) socket.write(encodeFrame(0, FRAME_KIND.DATA, replyPayload));
      else socket.write(Buffer.concat([replyPayload, Buffer.from("\n")]));
      return;
    }
    if (req.method === "doc.get") {
      sendFramed(socket, framed, 0, {
        jsonrpc: "2.0",
        id: req.id,
        result: { version: 3, value: { spaces: [] } },
      });
      return;
    }
    sendFramed(socket, framed, 0, { jsonrpc: "2.0", id: req.id, result: {} });
  }

  server.listen(socketPath);
  await once(server, "listening");

  return {
    setCoalesceFirstEvent(value: boolean) {
      coalesceFirstEvent = value;
    },
    setCoalesceCloseAfterFirstEvent(value: boolean) {
      coalesceCloseAfterFirstEvent = value;
    },
    setEventBeforeCloseEcho(value: boolean) {
      eventBeforeCloseEcho = value;
    },
    setUseNullChannel(value: boolean) {
      useNullChannel = value;
    },
    sendCredit(channel: number, bytes: number) {
      if (!activeSocket) throw new Error("No active socket");
      const credit = Buffer.allocUnsafe(4);
      credit.writeUInt32LE(bytes);
      activeSocket.write(encodeFrame(channel, FRAME_KIND.CREDIT, credit));
    },
    sendInvalidCredit(channel: number) {
      if (!activeSocket) throw new Error("No active socket");
      activeSocket.write(encodeFrame(channel, FRAME_KIND.CREDIT, Buffer.from([1, 2])));
    },
    /** Write a raw frame on the event channel (real hc coalesces multiple items per frame during bursts, or splits one item across frames on credit boundaries). */
    sendRawOnChannel(channel: number, bytes: Buffer) {
      if (!activeSocket) throw new Error("No active socket");
      activeSocket.write(encodeFrame(channel, FRAME_KIND.DATA, bytes));
    },
    sendOnChannel(channel: number, message: object) {
      if (!activeSocket) throw new Error("No active socket");
      sendFramed(activeSocket, activeFramed, channel, message);
    },
    closeChannel(channel: number) {
      if (!activeSocket) throw new Error("No active socket");
      activeSocket.write(encodeFrame(channel, FRAME_KIND.CLOSE, Buffer.alloc(0)));
    },
    stats() {
      return { subscribeCount, closedByClient: [...closedByClient] };
    },
  };
}

describe("CoreRpcSession framed events.subscribe", () => {
  test("同 chunk 返回 reply 与首条 channel 1 事件不丢帧，并支持 event / missed / heartbeat", async () => {
    const socketPath = join(root, "core.sock");
    const core = await startFramedEventCore(socketPath);
    core.setCoalesceFirstEvent(true);

    const session = await CoreRpcSession.connect(socketPath);
    try {
      const received: CoreEventNotification[] = [];
      const sub = await session.subscribeEvents({
        onEvent: (event) => received.push(event),
      });

      expect(sub.channel).toBe(1);
      expect(sub.initial.seq).toBe(10);
      expect(sub.initial.terminals).toHaveLength(1);
      expect(received).toEqual([
        {
          kind: "event",
          seq: 11,
          type: "title",
          terminal: "t1",
          data: { title: "same-chunk-title" },
          generation: session.generation,
        },
      ]);

      core.sendOnChannel(1, { jsonrpc: "2.0", method: "heartbeat", params: {} });
      core.sendOnChannel(1, {
        jsonrpc: "2.0",
        method: "missed",
        params: {
          seq: 25,
          terminals: [
            { address: "t1", state: "live" },
            { address: "t2", state: "finished", exit_code: 0 },
          ],
        },
      });

      await expect.poll(() => received).toHaveLength(3);
      expect(received[1]).toEqual({ kind: "heartbeat", generation: session.generation });
      expect(received[2]).toMatchObject({
        kind: "missed",
        seq: 25,
        generation: session.generation,
      });

      sub.close();
      await expect.poll(() => core.stats().closedByClient).toEqual([1]);
      // Control session stays open after receiving server CLOSE echo.
      expect(session.state).toBe("open");
    } finally {
      session.close();
    }
  });

  test("事件通道是按行的字节流：一帧里多条、一条跨帧都完整收到，订阅与会话不断", async () => {
    const socketPath = join(root, "core-ev-ndjson.sock");
    const core = await startFramedEventCore(socketPath);
    const session = await CoreRpcSession.connect(socketPath);
    try {
      const received: CoreEventNotification[] = [];
      const sub = await session.subscribeEvents({ onEvent: (event) => received.push(event) });
      const line = (seq: number) =>
        `${JSON.stringify({
          jsonrpc: "2.0",
          method: "event",
          params: { seq, type: "size", terminal: "t1", data: { cols: 80, rows: seq } },
        })}\n`;
      // During bursts hc batches multiple events into one frame (observed up to 33 events/frame during resize storms).
      core.sendRawOnChannel(1, Buffer.from(line(11) + line(12)));
      // When splitting frames by byte credit, a single event may span two frames.
      const split = line(13) + line(14);
      core.sendRawOnChannel(1, Buffer.from(split.slice(0, 30)));
      core.sendRawOnChannel(1, Buffer.from(split.slice(30)));
      await expect
        .poll(() => received.map((event) => (event.kind === "event" ? event.seq : -1)))
        .toEqual([11, 12, 13, 14]);
      expect(sub.state).toBe("open");
      expect(session.state).toBe("open");
    } finally {
      session.close();
    }
  });

  test("客户端关掉事件通道后，CLOSE 回显前在途的事件帧丢弃，控制会话不断", async () => {
    const socketPath = join(root, "core-ev-inflight.sock");
    const core = await startFramedEventCore(socketPath);
    core.setEventBeforeCloseEcho(true);
    const session = await CoreRpcSession.connect(socketPath);
    try {
      const sub = await session.subscribeEvents();
      sub.close();
      await expect.poll(() => core.stats().closedByClient).toEqual([1]);
      expect(session.state).toBe("open");
      // Channel ID is invalidated after the echo: subsequent data frames are still treated as protocol errors.
      core.sendOnChannel(1, { jsonrpc: "2.0", method: "heartbeat", params: {} });
      const closed = await session.closed;
      expect(closed.code).toBe("protocol_error");
    } finally {
      session.close();
    }
  });

  test("服务端单独关闭事件通道（CLOSE）时不关闭控制会话，同会话 RPC 照常工作且可重订阅新通道", async () => {
    const socketPath = join(root, "core-close-ev.sock");
    const core = await startFramedEventCore(socketPath);
    const session = await CoreRpcSession.connect(socketPath);
    try {
      const sub1 = await session.subscribeEvents();
      expect(sub1.channel).toBe(1);

      let closedError: CoreSessionError | undefined;
      sub1.onClose((err) => {
        closedError = err;
      });

      core.closeChannel(1);
      const err = await sub1.closed;
      expect(err).toBeInstanceOf(CoreSessionError);
      expect(err.stage).toBe("stream");
      expect(err.code).toBe("closed");
      expect(closedError).toBe(err);

      // Control connection remains alive and can execute RPCs normally.
      expect(session.state).toBe("open");
      const doc = await session.call("doc.get", { name: "herdr-app" });
      expect(doc).toEqual({ version: 3, value: { spaces: [] } });

      // Re-establish a logical event subscription on the same CoreRpcSession, assigned new channel 2.
      const received2: CoreEventNotification[] = [];
      const sub2 = await session.subscribeEvents({
        onEvent: (event) => received2.push(event),
      });
      expect(sub2.channel).toBe(2);
      core.sendOnChannel(2, {
        jsonrpc: "2.0",
        method: "event",
        params: { seq: 12, type: "removed", terminal: "t1", data: null },
      });
      await expect.poll(() => received2).toHaveLength(1);
      expect(received2[0]).toMatchObject({
        kind: "event",
        seq: 12,
        type: "removed",
        terminal: "t1",
      });
      expect(core.stats().subscribeCount).toBe(2);
      sub2.close();
    } finally {
      session.close();
    }
  });

  test("事件通道空闲超时仅关闭事件订阅并发送 CLOSE，不销毁控制会话", async () => {
    const socketPath = join(root, "core-idle-ev.sock");
    const core = await startFramedEventCore(socketPath);
    const session = await CoreRpcSession.connect(socketPath);
    try {
      const sub = await session.subscribeEvents({ idleTimeoutMs: 60 });
      const err = await sub.closed;
      expect(err.stage).toBe("stream");
      expect(err.code).toBe("timeout");
      expect(session.state).toBe("open");
      await expect.poll(() => core.stats().closedByClient).toEqual([1]);
    } finally {
      session.close();
    }
  });

  test("兼容 channel: null（channel 0 推送）的测试替身事件通知", async () => {
    const socketPath = join(root, "core-null-ch.sock");
    const core = await startFramedEventCore(socketPath);
    core.setUseNullChannel(true);
    const session = await CoreRpcSession.connect(socketPath);
    try {
      const received: CoreEventNotification[] = [];
      const sub = await session.subscribeEvents({
        onEvent: (event) => received.push(event),
      });
      expect(sub.channel).toBeNull();
      core.sendOnChannel(0, {
        jsonrpc: "2.0",
        method: "event",
        params: { seq: 15, type: "labels", terminal: "t1", data: { labels: { a: "1" } } },
      });
      await expect.poll(() => received).toHaveLength(1);
      expect(received[0]).toMatchObject({ kind: "event", seq: 15, type: "labels", terminal: "t1" });
      sub.close();
    } finally {
      session.close();
    }
  });

  test("同 chunk 返回 reply + 增量事件 + CLOSE 时，延迟注册 onEvent/onClose 仍完整收到事件与关闭且控制会话不中断", async () => {
    const socketPath = join(root, "core-same-chunk-close.sock");
    const core = await startFramedEventCore(socketPath);
    core.setCoalesceFirstEvent(true);
    core.setCoalesceCloseAfterFirstEvent(true);

    const session = await CoreRpcSession.connect(socketPath);
    try {
      const sub = await session.subscribeEvents();
      expect(sub.initial.seq).toBe(10);
      expect(sub.state).toBe("closed");

      const received: CoreEventNotification[] = [];
      sub.onEvent((event) => received.push(event));
      expect(received).toEqual([
        {
          kind: "event",
          seq: 11,
          type: "title",
          terminal: "t1",
          data: { title: "same-chunk-title" },
          generation: session.generation,
        },
      ]);

      let closedError: CoreSessionError | undefined;
      sub.onClose((err) => {
        closedError = err;
      });
      expect(closedError).toBeInstanceOf(CoreSessionError);
      expect(closedError?.stage).toBe("stream");
      expect(closedError?.code).toBe("closed");
      expect(session.state).toBe("open");
    } finally {
      session.close();
    }
  });

  test("事件缓冲超出 maxBufferedEvents 上限时安全关闭事件订阅，不销毁底层控制会话", async () => {
    const socketPath = join(root, "core-ev-backpressure.sock");
    const core = await startFramedEventCore(socketPath);
    const session = await CoreRpcSession.connect(socketPath);
    try {
      const sub = await session.subscribeEvents({ maxBufferedEvents: 2 });
      expect(sub.channel).toBe(1);

      // Omit onEvent so buffered events exceed limit 2 (the 3rd event triggers backpressure protection).
      for (const seq of [11, 12, 13]) {
        core.sendOnChannel(1, {
          jsonrpc: "2.0",
          method: "event",
          params: { seq, type: "title", terminal: "t1", data: { title: `t-${seq}` } },
        });
      }

      const err = await sub.closed;
      expect(err).toBeInstanceOf(CoreSessionError);
      expect(err.stage).toBe("stream");
      expect(err.code).toBe("backpressure");
      expect(session.state).toBe("open");
      await expect.poll(() => core.stats().closedByClient).toEqual([1]);
    } finally {
      session.close();
    }
  });

  test("合法 FRAME_KIND.CREDIT 通知 onCredit 钩子且不中断会话，非法长度 CREDIT 关闭对应通道或会话", async () => {
    const socketPath = join(root, "core-ev-credit.sock");
    const core = await startFramedEventCore(socketPath);
    const credits: { channel: number; bytes: number }[] = [];
    const session = await CoreRpcSession.connect(socketPath, {
      onCredit: (event) => credits.push(event),
    });
    try {
      const sub = await session.subscribeEvents();
      expect(sub.channel).toBe(1);

      core.sendCredit(0, 4096);
      core.sendCredit(1, 8192);
      await expect
        .poll(() => credits)
        .toEqual([
          { channel: 0, bytes: 4096 },
          { channel: 1, bytes: 8192 },
        ]);
      expect(session.state).toBe("open");
      expect(sub.state).toBe("open");

      // Invalid CREDIT length on the event channel closes only that event channel without affecting the control session.
      core.sendInvalidCredit(1);
      const err = await sub.closed;
      expect(err.stage).toBe("stream");
      expect(err.code).toBe("protocol_error");
      expect(session.state).toBe("open");
    } finally {
      session.close();
    }
  });
});
