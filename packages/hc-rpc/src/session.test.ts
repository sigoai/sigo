import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  CoreIdentityChangedError,
  CoreRpcError,
  CoreRpcSession,
  CoreSessionError,
  encodeFrame,
  execSessionProgram,
  FRAME_KIND,
  observeCore,
  openActiveCore,
  probeCoreAlive,
  readSessionMachines,
  type CoreSessionNotification,
} from "./index.ts";

let root: string;
const servers: Server[] = [];
const activeSockets = new Set<Socket>();

interface FramedRequest {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

interface TestPeer {
  socket: Socket;
  framed: boolean;
  sendReply(id: number, result: unknown): void;
  sendError(id: number, kind: string, message?: string): void;
  sendNotification(method: string, params?: unknown): void;
  sendRaw(buffer: Buffer): void;
}

async function startFramedCore(
  onRequest: (req: FramedRequest, peer: TestPeer) => void | Promise<void>,
  options: {
    coreId?: string;
    coreName?: string | null;
    acceptFramed?: boolean;
    hangHello?: boolean;
    features?: string[];
  } = {},
): Promise<{ path: string; sockets: Set<Socket> }> {
  const path = join(root, `core-${servers.length + 1}.sock`);
  const coreId = options.coreId ?? "core-1";
  const coreName = options.coreName ?? "local-core";
  const acceptFramed = options.acceptFramed ?? true;
  const serverSockets = new Set<Socket>();

  const server = createServer((socket) => {
    activeSockets.add(socket);
    serverSockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      activeSockets.delete(socket);
      serverSockets.delete(socket);
    });

    let framed = false;
    let pending: Buffer = Buffer.alloc(0);

    const writeMessage = (payload: object) => {
      const json = Buffer.from(JSON.stringify(payload));
      if (socket.destroyed) return;
      if (framed) {
        socket.write(encodeFrame(0, FRAME_KIND.DATA, json));
      } else {
        socket.write(Buffer.concat([json, Buffer.from("\n")]));
      }
    };

    const peer: TestPeer = {
      socket,
      get framed() {
        return framed;
      },
      sendReply(id, result) {
        writeMessage({ jsonrpc: "2.0", id, result });
      },
      sendError(id, kind, message) {
        writeMessage({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, ...(message && { message }), data: { kind } },
        });
      },
      sendNotification(method, params) {
        writeMessage({ jsonrpc: "2.0", method, ...(params !== undefined && { params }) });
      },
      sendRaw(buffer) {
        if (!socket.destroyed) socket.write(buffer);
      },
    };

    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length > 0) {
        let payload: Buffer;
        if (framed) {
          if (pending.length < 9) return;
          const length = pending.readUInt32LE(5);
          if (pending.length < 9 + length) return;
          payload = pending.subarray(9, 9 + length);
          pending = pending.subarray(9 + length);
        } else {
          const newline = pending.indexOf(10);
          if (newline < 0) return;
          payload = pending.subarray(0, newline);
          pending = pending.subarray(newline + 1);
        }

        const parsed = JSON.parse(payload.toString()) as FramedRequest;
        if (parsed.method === "hello") {
          if (options.hangHello) continue;
          const useFramed = acceptFramed && parsed.params["framed"] === true;
          peer.sendReply(parsed.id, {
            generation: 1,
            framed: useFramed,
            ...(options.features && { features: options.features }),
            core: { id: coreId, ...(coreName !== null && { name: coreName }) },
          });
          framed = useFramed;
          continue;
        }
        void onRequest(parsed, peer);
      }
    });
  });

  server.listen(path);
  await once(server, "listening");
  servers.push(server);
  return { path, sockets: serverSockets };
}

beforeEach(() => {
  root = mkdtempSync("/tmp/sigo-hc-rpc-");
});

afterEach(async () => {
  for (const socket of activeSockets) socket.destroy();
  activeSockets.clear();
  await Promise.all(
    servers.splice(0).map(async (server) => {
      const closed = once(server, "close");
      server.close();
      await closed;
    }),
  );
  rmSync(root, { recursive: true, force: true });
});

describe("CoreRpcSession", () => {
  test("长期 framed 会话支持 channel 0 多路复用并发请求并按 id 乱序匹配回复", async () => {
    const held: { id: number; peer: TestPeer }[] = [];
    const core = await startFramedCore((req, peer) => {
      if (req.method === "slow") {
        held.push({ id: req.id, peer });
        return;
      }
      if (req.method === "fast") {
        peer.sendReply(req.id, { echoed: req.params["value"] });
      }
    });

    const session = await CoreRpcSession.connect(core.path, { requireFramed: true });
    try {
      expect(session.coreId).toBe("core-1");
      expect(session.coreName).toBe("local-core");
      expect(session.framed).toBe(true);
      expect(session.state).toBe("open");

      const slowPromise = session.call("slow", { tag: "first" }, { timeoutMs: 2_000 });
      const fastPromise = session.call("fast", { value: "second" }, { timeoutMs: 2_000 });

      await expect(fastPromise).resolves.toEqual({ echoed: "second" });
      expect(held).toHaveLength(1);
      held[0]?.peer.sendReply(held[0].id, { done: true });
      await expect(slowPromise).resolves.toEqual({ done: true });
      expect(session.pendingCount).toBe(0);
      expect(core.sockets.size).toBe(1);
    } finally {
      session.close();
    }
  });

  test("单次 RPC 超时只清理该调用，不中断会话，迟到与未知 id 回复不会串扰其他请求", async () => {
    const slowReplies: (() => void)[] = [];
    let lastPeer: TestPeer | undefined;
    const core = await startFramedCore((req, peer) => {
      lastPeer = peer;
      if (req.method === "terminal.list") {
        slowReplies.push(() => peer.sendReply(req.id, { terminals: [{ address: "late" }] }));
        return;
      }
      if (req.method === "doc.get") {
        peer.sendReply(req.id, { version: 3, value: { ok: true } });
      }
    });

    const session = await CoreRpcSession.connect(core.path, { requireFramed: true });
    try {
      const slow = session.call("terminal.list", { all: true }, { timeoutMs: 80 });
      await expect(slow).rejects.toSatisfy((error: unknown) => {
        return (
          error instanceof CoreSessionError &&
          error.stage === "rpc" &&
          error.code === "timeout" &&
          error.method === "terminal.list"
        );
      });

      // Session remains open and pending requests are cleaned up.
      expect(session.state).toBe("open");
      expect(session.pendingCount).toBe(0);

      // Late terminal.list reply and unknown-id reply must both be safely discarded.
      slowReplies[0]?.();
      lastPeer?.sendReply(99_999, { bogus: true });

      // Subsequent requests on the same session still receive their exact replies.
      await expect(session.call("doc.get", { name: "herdr-app" })).resolves.toEqual({
        version: 3,
        value: { ok: true },
      });
      expect(session.state).toBe("open");
    } finally {
      session.close();
    }
  });

  test("单次 RPC 经 AbortSignal 取消时只拒绝该调用，会话继续服务后续请求", async () => {
    const held: { id: number; peer: TestPeer }[] = [];
    const core = await startFramedCore((req, peer) => {
      if (req.method === "terminal.list") {
        held.push({ id: req.id, peer });
        return;
      }
      peer.sendReply(req.id, { ok: req.method });
    });

    const session = await CoreRpcSession.connect(core.path, { requireFramed: true });
    try {
      const controller = new AbortController();
      const pending = session.call(
        "terminal.list",
        {},
        { signal: controller.signal, timeoutMs: 5_000 },
      );
      controller.abort();

      await expect(pending).rejects.toSatisfy((error: unknown) => {
        return (
          error instanceof CoreSessionError && error.stage === "rpc" && error.code === "aborted"
        );
      });
      expect(session.state).toBe("open");
      expect(session.pendingCount).toBe(0);

      // Late reply arriving later is safely discarded.
      held[0]?.peer.sendReply(held[0].id, { stale: true });

      await expect(session.call("ping", {})).resolves.toEqual({ ok: "ping" });
    } finally {
      session.close();
    }
  });

  test("服务端通知（event / missed / heartbeat）经预留钩子分发，不干扰在途 RPC", async () => {
    const received: CoreSessionNotification[] = [];
    const core = await startFramedCore((req, peer) => {
      peer.sendNotification("heartbeat");
      peer.sendNotification("event", { seq: 1, type: "status", terminal: "t1", data: {} });
      peer.sendNotification("missed", { seq: 5, terminals: [] });
      peer.sendReply(req.id, { matched: true });
    });

    const session = await CoreRpcSession.connect(core.path, {
      requireFramed: true,
      onNotification: (notification) => received.push(notification),
    });
    try {
      await expect(session.call("terminal.get", { terminal: "t1" })).resolves.toEqual({
        matched: true,
      });
      expect(received.map((n) => n.method)).toEqual(["heartbeat", "event", "missed"]);
    } finally {
      session.close();
    }
  });

  test("RPC 业务错误抛出 CoreRpcError；连接关闭时批量拒绝在途调用并标出写操作 outcomeUnknown", async () => {
    const core = await startFramedCore((req, peer) => {
      if (req.method === "terminal.get") {
        peer.sendError(req.id, "not_found", "missing terminal");
        return;
      }
      if (req.method === "terminal.run") {
        // Drop the connection immediately after receiving a write request to simulate a lost acknowledgment.
        peer.socket.destroy();
      }
    });

    const session = await CoreRpcSession.connect(core.path, { requireFramed: true });
    await expect(session.call("terminal.get", { terminal: "t9" })).rejects.toSatisfy(
      (error: unknown) => error instanceof CoreRpcError && error.kind === "not_found",
    );

    const writeCall = session.call("terminal.run", { argv: ["/bin/sh"] }, { write: true });
    await expect(writeCall).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof CoreSessionError &&
        error.stage === "stream" &&
        error.code === "closed" &&
        error.outcomeUnknown
      );
    });
    const closedError = await session.closed;
    expect(closedError.stage).toBe("stream");
    expect(session.state).toBe("closed");
  });

  test("建连失败、握手超时与身份不匹配返回对应类型化错误", async () => {
    // Connection failure
    await expect(
      CoreRpcSession.connect(join(root, "missing.sock"), { connectTimeoutMs: 500 }),
    ).rejects.toSatisfy(
      (error: unknown) => error instanceof CoreSessionError && error.stage === "connect",
    );

    // Handshake timeout
    const hung = await startFramedCore(() => {}, { hangHello: true });
    await expect(CoreRpcSession.connect(hung.path, { handshakeTimeoutMs: 80 })).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof CoreSessionError &&
        error.stage === "handshake" &&
        error.code === "timeout",
    );

    // Identity changed
    const other = await startFramedCore(() => {}, { coreId: "core-new" });
    await expect(
      CoreRpcSession.connect(other.path, { expectedCoreId: "core-old" }),
    ).rejects.toBeInstanceOf(CoreIdentityChangedError);
  });

  test("probeCoreAlive 能确认活跃 core、发现身份变化并在挂死时超时", async () => {
    const alive = await startFramedCore(() => {}, { coreId: "core-live" });
    await expect(probeCoreAlive(alive.path, { expectedCoreId: "core-live" })).resolves.toEqual({
      coreId: "core-live",
      coreName: "local-core",
    });

    await expect(
      probeCoreAlive(alive.path, { expectedCoreId: "core-other" }),
    ).rejects.toBeInstanceOf(CoreIdentityChangedError);

    const hung = await startFramedCore(() => {}, { hangHello: true });
    await expect(probeCoreAlive(hung.path, { timeoutMs: 80 })).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof CoreSessionError &&
        error.stage === "handshake" &&
        error.code === "timeout",
    );
  });

  test("readSessionMachines 通过长期会话调用 machine.list；超时或业务错误不破坏底层会话", async () => {
    let listAttempts = 0;
    const { path } = await startFramedCore((req, peer) => {
      if (req.method === "machine.list") {
        listAttempts += 1;
        if (listAttempts === 1) {
          peer.sendReply(req.id, {
            machines: [
              { id: "machine-a", name: "alpha", state: "connected", since_ms: null, why: null },
              {
                id: "machine-b",
                name: "beta",
                state: "unreachable",
                since_ms: 1234,
                why: "ssh closed",
              },
            ],
          });
          return;
        }
        if (listAttempts === 2) {
          // Simulate a slow response to trigger a per-call timeout
          return;
        }
        peer.sendError(req.id, "method_not_found", "unsupported");
        return;
      }
      if (req.method === "terminal.get") {
        peer.sendReply(req.id, { address: "t1", state: "live" });
      }
    });

    const session = await CoreRpcSession.connect(path);
    try {
      const reply = await readSessionMachines(session);
      expect(reply).toEqual({
        machines: [
          { id: "machine-a", name: "alpha", state: "connected", since_ms: null, why: null },
          {
            id: "machine-b",
            name: "beta",
            state: "unreachable",
            since_ms: 1234,
            why: "ssh closed",
          },
        ],
      });

      await expect(readSessionMachines(session, { timeoutMs: 60 })).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof CoreSessionError && error.stage === "rpc" && error.code === "timeout",
      );
      expect(session.state).toBe("open");

      // Other RPCs on the same session remain usable
      await expect(session.call("terminal.get", { terminal: "t1" })).resolves.toEqual({
        address: "t1",
        state: "live",
      });

      // Explicit business error from core throws CoreRpcError as-is without breaking the session
      await expect(readSessionMachines(session)).rejects.toBeInstanceOf(CoreRpcError);
      expect(session.state).toBe("open");
    } finally {
      session.close();
    }
  });

  test("maxInFlight 限制在途并发；排队请求待释放后发送，排队期间取消不标 outcomeUnknown", async () => {
    const held: { id: number; tag: unknown; peer: TestPeer }[] = [];
    const core = await startFramedCore((req, peer) => {
      if (req.method === "slow") {
        held.push({ id: req.id, tag: req.params["tag"], peer });
      }
    });

    const session = await CoreRpcSession.connect(core.path, {
      requireFramed: true,
      maxInFlight: 2,
    });
    try {
      const p1 = session.call("slow", { tag: 1 }, { timeoutMs: 2_000 });
      const p2 = session.call("slow", { tag: 2 }, { timeoutMs: 2_000 });
      const abort3 = new AbortController();
      const p3 = session.call(
        "slow",
        { tag: 3 },
        {
          timeoutMs: 2_000,
          write: true,
          signal: abort3.signal,
        },
      );
      const p4 = session.call("slow", { tag: 4 }, { timeoutMs: 2_000 });

      // Only the first 2 are sent to core; the last 2 remain queued
      await expect.poll(() => held.length).toBe(2);
      expect(held.map((h) => h.tag)).toEqual([1, 2]);
      expect(session.pendingCount).toBe(2);

      // Cancelled while queued: never written to the socket, so outcomeUnknown must be false
      abort3.abort();
      await expect(p3).rejects.toSatisfy((error: unknown) => {
        return (
          error instanceof CoreSessionError &&
          error.stage === "rpc" &&
          error.code === "aborted" &&
          !error.outcomeUnknown
        );
      });

      // Once #1 completes, #4 (skipping cancelled #3) is dispatched immediately
      held[0]?.peer.sendReply(held[0].id, { done: 1 });
      await expect(p1).resolves.toEqual({ done: 1 });
      await expect.poll(() => held.map((h) => h.tag)).toEqual([1, 2, 4]);

      held[1]?.peer.sendReply(held[1].id, { done: 2 });
      held[2]?.peer.sendReply(held[2].id, { done: 4 });
      await expect(p2).resolves.toEqual({ done: 2 });
      await expect(p4).resolves.toEqual({ done: 4 });
      expect(session.pendingCount).toBe(0);
    } finally {
      session.close();
    }
  });

  test("大写入触发 socket 背压时等待 drain，且不丢请求", async () => {
    const received: number[] = [];
    const serverSockets = new Set<Socket>();
    const core = await startFramedCore((req, peer) => {
      serverSockets.add(peer.socket);
      received.push(Number(req.params["seq"]));
      peer.sendReply(req.id, { seq: req.params["seq"] });
    });

    const session = await CoreRpcSession.connect(core.path, {
      requireFramed: true,
      maxInFlight: 64,
    });
    try {
      // Pause peer reads and write large payloads consecutively to fill the client socket write buffer and wait for drain
      const payload = "x".repeat(64 * 1024);
      const calls: Promise<unknown>[] = [];
      for (let i = 0; i < 20; i += 1) {
        calls.push(session.call("echo", { seq: i, payload }, { timeoutMs: 5_000 }));
      }
      const results = await Promise.all(calls);
      expect(results).toHaveLength(20);
      expect(received).toHaveLength(20);
    } finally {
      session.close();
    }
  });

  test("execSessionProgram 正确解码合法响应并拒绝非法结构", async () => {
    let mode: "valid" | "bad_code" = "valid";
    const core = await startFramedCore((req, peer) => {
      if (req.method === "machine.exec") {
        if (mode === "valid") {
          peer.sendReply(req.id, {
            code: 0,
            stdout: Buffer.from("hello").toString("base64"),
            stderr: Buffer.from("warn").toString("base64"),
            timed_out: false,
            truncated: true,
          });
        } else {
          peer.sendReply(req.id, { code: "not-a-number", stdout: "", stderr: "" });
        }
      }
    });

    const session = await CoreRpcSession.connect(core.path, { requireFramed: true });
    try {
      const ok = await execSessionProgram(session, { argv: ["echo", "hello"] });
      expect(ok.code).toBe(0);
      expect(ok.stdout.toString()).toBe("hello");
      expect(ok.stderr.toString()).toBe("warn");
      expect(ok.timedOut).toBe(false);
      expect(ok.truncated).toBe(true);

      mode = "bad_code";
      await expect(execSessionProgram(session, { argv: ["echo"] })).rejects.toThrow(
        "Invalid machine.exec reply.",
      );
    } finally {
      session.close();
    }
  });

  test.each([
    { supported: true, multiplexed: true },
    { supported: true, multiplexed: false },
    { supported: false, multiplexed: true },
    { supported: false, multiplexed: false },
  ])(
    "uses the initial grid only with size control ($supported, multiplexed: $multiplexed)",
    async ({ supported, multiplexed }) => {
      const requests: Record<string, unknown>[] = [];
      const core = await startFramedCore(
        (req, peer) => {
          if (req.method !== "terminal.attach") return;
          requests.push(req.params);
          peer.sendReply(req.id, {
            channel: 1,
            terminal: { address: "t1", cols: 200, rows: 120 },
            ...(supported ? { size_control: true } : { resize_notifications: true }),
          });
          peer.sendRaw(
            encodeFrame(
              1,
              supported ? FRAME_KIND.SIZE_CONTROL : FRAME_KIND.RESIZE,
              Buffer.from(supported ? [108, 0, 36, 0, 1] : [200, 0, 120, 0]),
            ),
          );
          peer.sendRaw(encodeFrame(1, FRAME_KIND.DATA, Buffer.from("first paint")));
        },
        { features: supported ? ["size_control"] : [] },
      );
      const session = multiplexed
        ? await CoreRpcSession.connect(core.path, { requireFramed: true })
        : undefined;
      const signal = new AbortController();
      const stream = observeCore(core.path, "core-1", "t1", signal.signal, {
        ...(session && { streamSession: session }),
        initialGrid: { cols: 108, rows: 36 },
      });
      try {
        const first = await stream.next();
        expect(requests).toEqual([
          supported
            ? {
                terminal: "t1",
                cols: 108,
                rows: 36,
                observe: false,
                resize_notifications: false,
                size_control: true,
                resumed: true,
              }
            : { terminal: "t1", cols: 80, rows: 24, observe: true, resize_notifications: true },
        ]);
        expect(first.value).toEqual({
          kind: "resize",
          cols: supported ? 108 : 200,
          rows: supported ? 36 : 120,
        });
        expect((await stream.next()).value).toEqual({
          kind: "data",
          data: Buffer.from("first paint"),
        });
      } finally {
        signal.abort();
        await stream.return(undefined);
        session?.close();
      }
    },
  );

  test("observeCore 在 resize_notifications: false 时复用传入的共享 CoreRpcSession 轮询尺寸而不新建连接", async () => {
    let totalConnections = 0;
    let gridCalls = 0;
    let cols = 80;
    let rows = 24;
    const path = join(root, "core-observe-shared.sock");

    const server = createServer((socket) => {
      totalConnections += 1;
      activeSockets.add(socket);
      socket.on("error", () => socket.destroy());
      socket.once("close", () => activeSockets.delete(socket));

      let framed = false;
      let buf: Buffer = Buffer.alloc(0);

      socket.on("data", (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length > 0) {
          let payload: Buffer;
          if (framed) {
            if (buf.length < 9) return;
            const kind = buf.readUInt8(4);
            const length = buf.readUInt32LE(5);
            if (buf.length < 9 + length) return;
            payload = buf.subarray(9, 9 + length);
            buf = buf.subarray(9 + length);
            if (kind !== FRAME_KIND.DATA) continue;
          } else {
            const nl = buf.indexOf(10);
            if (nl < 0) return;
            payload = buf.subarray(0, nl);
            buf = buf.subarray(nl + 1);
          }
          const req = JSON.parse(payload.toString()) as FramedRequest;
          const send = (reply: object) => {
            const json = Buffer.from(JSON.stringify(reply));
            if (framed) socket.write(encodeFrame(0, FRAME_KIND.DATA, json));
            else socket.write(Buffer.concat([json, Buffer.from("\n")]));
          };
          if (req.method === "hello") {
            send({
              jsonrpc: "2.0",
              id: req.id,
              result: { generation: 1, framed: true, core: { id: "core-obs-1", name: "mac" } },
            });
            framed = true;
            continue;
          }
          if (req.method === "terminal.attach") {
            send({
              jsonrpc: "2.0",
              id: req.id,
              result: {
                channel: 1,
                resize_notifications: false,
                terminal: { address: "m/t1", cols, rows },
              },
            });
            socket.write(encodeFrame(1, FRAME_KIND.DATA, Buffer.from("hello")));
            continue;
          }
          if (req.method === "terminal.get") {
            gridCalls += 1;
            cols = 120;
            rows = 40;
            send({
              jsonrpc: "2.0",
              id: req.id,
              result: { address: "m/t1", cols, rows },
            });
          }
        }
      });
    });

    server.listen(path);
    await once(server, "listening");
    servers.push(server);

    const sharedSession = await CoreRpcSession.connect(path, { requireFramed: true });
    try {
      expect(totalConnections).toBe(1);
      const abort = new AbortController();
      const events: unknown[] = [];
      for await (const event of observeCore(path, "core-obs-1", "m/t1", abort.signal, {
        session: sharedSession,
      })) {
        events.push(event);
        if (event.kind === "resize" && event.cols === 120) {
          abort.abort();
          break;
        }
      }
      expect(gridCalls).toBeGreaterThanOrEqual(1);
      // Only the shared control connection + 1 viewer screen stream connection; no 3rd connection opened for pollGrids
      expect(totalConnections).toBe(2);
      // Shared external session stays open after the observe stream ends
      expect(sharedSession.state).toBe("open");
    } finally {
      sharedSession.close();
    }
  });

  test("画面流的 credit 按一轮攒起来归还：一次到达的多帧只回少数几条 CREDIT，字节总数不差（SIGO-296）", async () => {
    const path = join(root, "core-observe-credit.sock");
    const FRAMES = 50;
    const SIZE = 1000;
    const credits: number[] = [];
    const server = createServer((socket) => {
      activeSockets.add(socket);
      socket.on("error", () => socket.destroy());
      socket.once("close", () => activeSockets.delete(socket));
      let framed = false;
      let buf: Buffer = Buffer.alloc(0);
      socket.on("data", (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length > 0) {
          let payload: Buffer;
          if (framed) {
            if (buf.length < 9) return;
            const kind = buf.readUInt8(4);
            const length = buf.readUInt32LE(5);
            if (buf.length < 9 + length) return;
            payload = buf.subarray(9, 9 + length);
            buf = buf.subarray(9 + length);
            if (kind === FRAME_KIND.CREDIT) credits.push(payload.readUInt32LE(0));
            if (kind !== FRAME_KIND.DATA) continue;
          } else {
            const nl = buf.indexOf(10);
            if (nl < 0) return;
            payload = buf.subarray(0, nl);
            buf = buf.subarray(nl + 1);
          }
          const req = JSON.parse(payload.toString()) as FramedRequest;
          const send = (reply: object) => {
            const json = Buffer.from(JSON.stringify(reply));
            if (framed) socket.write(encodeFrame(0, FRAME_KIND.DATA, json));
            else socket.write(Buffer.concat([json, Buffer.from("\n")]));
          };
          if (req.method === "hello") {
            send({
              jsonrpc: "2.0",
              id: req.id,
              result: { generation: 1, framed: true, core: { id: "core-credit", name: "mac" } },
            });
            framed = true;
            continue;
          }
          if (req.method === "terminal.attach") {
            send({
              jsonrpc: "2.0",
              id: req.id,
              result: {
                channel: 1,
                resize_notifications: true,
                terminal: { address: "m/t1", cols: 80, rows: 24 },
              },
            });
            // Flood screen: write many frames at once (core sends per-PTY-read frames that often arrive together).
            socket.write(encodeFrame(1, FRAME_KIND.RESIZE, Buffer.from([80, 0, 24, 0])));
            socket.write(
              Buffer.concat(
                Array.from({ length: FRAMES }, () =>
                  encodeFrame(1, FRAME_KIND.DATA, Buffer.alloc(SIZE, 120)),
                ),
              ),
            );
          }
        }
      });
    });
    server.listen(path);
    await once(server, "listening");
    servers.push(server);

    const abort = new AbortController();
    let received = 0;
    const reading = (async () => {
      for await (const event of observeCore(path, "core-credit", "m/t1", abort.signal))
        if (event.kind === "data") received += event.data.length;
    })().catch(() => undefined);
    await expect.poll(() => received).toBe(FRAMES * SIZE);
    await expect.poll(() => credits.reduce((sum, bytes) => sum + bytes, 0)).toBe(FRAMES * SIZE);
    // Per-frame return would emit 50 frames; batching per turn emits only one CREDIT per macrotask turn (socket read chunk).
    expect(credits.length).toBeLessThanOrEqual(FRAMES / 5);
    abort.abort();
    await reading;
  });

  test.each([
    [true, FRAME_KIND.AUTOMATIC_INPUT],
    [false, FRAME_KIND.DATA],
    [undefined, FRAME_KIND.DATA],
  ] as const)(
    "active stream sends query answers per automatic_input=%s and cell pixels as FACTS (SIGO-353)",
    async (automatic, answerKind) => {
      const path = join(root, `core-active-${String(automatic)}.sock`);
      const frames: { kind: number; payload: Buffer }[] = [];
      const attaches: Record<string, unknown>[] = [];
      const server = createServer((socket) => {
        activeSockets.add(socket);
        socket.on("error", () => socket.destroy());
        socket.once("close", () => activeSockets.delete(socket));
        let framed = false;
        let buf: Buffer = Buffer.alloc(0);
        socket.on("data", (chunk: Buffer) => {
          buf = Buffer.concat([buf, chunk]);
          while (buf.length > 0) {
            let payload: Buffer;
            if (framed) {
              if (buf.length < 9) return;
              const channel = buf.readUInt32LE(0);
              const kind = buf.readUInt8(4);
              const length = buf.readUInt32LE(5);
              if (buf.length < 9 + length) return;
              payload = buf.subarray(9, 9 + length);
              buf = buf.subarray(9 + length);
              if (channel === 1) {
                // CREDIT returns the first paint's bytes; only commands matter here.
                if (kind !== FRAME_KIND.CREDIT)
                  frames.push({ kind, payload: Buffer.from(payload) });
                continue;
              }
            } else {
              const nl = buf.indexOf(10);
              if (nl < 0) return;
              payload = buf.subarray(0, nl);
              buf = buf.subarray(nl + 1);
            }
            const req = JSON.parse(payload.toString()) as FramedRequest;
            const send = (reply: object) => {
              const json = Buffer.from(JSON.stringify(reply));
              if (framed) socket.write(encodeFrame(0, FRAME_KIND.DATA, json));
              else socket.write(Buffer.concat([json, Buffer.from("\n")]));
            };
            if (req.method === "hello") {
              send({
                jsonrpc: "2.0",
                id: req.id,
                result: { generation: 1, framed: true, core: { id: "core-active", name: "mac" } },
              });
              framed = true;
            } else if (req.method === "terminal.attach") {
              attaches.push(req.params);
              send({
                jsonrpc: "2.0",
                id: req.id,
                result: {
                  channel: 1,
                  resize_notifications: true,
                  ...(automatic !== undefined && { automatic_input: automatic }),
                  terminal: { address: "t1", cols: 80, rows: 24 },
                },
              });
              socket.write(encodeFrame(1, FRAME_KIND.DATA, Buffer.from("first paint")));
            }
          }
        });
      });
      server.listen(path);
      await once(server, "listening");
      servers.push(server);

      const abort = new AbortController();
      const active = await openActiveCore(
        path,
        "core-active",
        "t1",
        { cols: 80, rows: 24 },
        abort.signal,
      );
      expect(attaches).toEqual([expect.objectContaining({ observe: false })]);
      // The single active channel forwards its own screen bytes instead of discarding them (ADR-0049 decision 8).
      const first = await active.events.next();
      expect(first.done).toBe(false);
      expect(first.value).toEqual({ kind: "data", data: Buffer.from("first paint") });
      expect(active.send({ kind: "facts", cell: [18, 36] })).toBe(true);
      expect(active.send({ kind: "automatic", data: Buffer.from("\x1b_Gi=1;OK\x1b\\") })).toBe(
        true,
      );
      await expect.poll(() => frames.length).toBe(2);
      expect(frames[0]?.kind).toBe(FRAME_KIND.FACTS);
      expect(JSON.parse(frames[0]?.payload.toString() ?? "")).toEqual({ cell: [18, 36] });
      expect(frames[1]?.kind).toBe(answerKind);
      expect(frames[1]?.payload.toString()).toBe("\x1b_Gi=1;OK\x1b\\");
      abort.abort();
      expect((await active.events.next()).done).toBe(true);
    },
  );
});
