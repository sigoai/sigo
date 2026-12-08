import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  computeReconnectDelay,
  CoreIdentityChangedError,
  CoreRpcSession,
  CoreSessionError,
  encodeFrame,
  FRAME_KIND,
  type CoreHeartbeatEvent,
  type CoreSessionNotification,
} from "./index.ts";

let root: string;
const servers: Server[] = [];
const activeSockets = new Set<Socket>();

interface ControlledCore {
  readonly path: string;
  setCoreId(id: string): void;
  setFrozen(frozen: boolean): void;
  helloCount(): number;
  closeAll(): void;
  sendNotificationToAll(method: string, params?: unknown): void;
}

async function startControlledCore(initialCoreId = "core-stable"): Promise<ControlledCore> {
  const path = join(root, `core-recovery-${servers.length + 1}.sock`);
  let coreId = initialCoreId;
  let frozen = false;
  let hellos = 0;
  const serverSockets = new Set<{ socket: Socket; framed: boolean }>();

  const server = createServer((socket) => {
    activeSockets.add(socket);
    const conn = { socket, framed: false };
    serverSockets.add(conn);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      activeSockets.delete(socket);
      serverSockets.delete(conn);
    });

    let pending: Buffer = Buffer.alloc(0);
    const writeMessage = (payload: object) => {
      if (socket.destroyed) return;
      const json = Buffer.from(JSON.stringify(payload));
      if (conn.framed) socket.write(encodeFrame(0, FRAME_KIND.DATA, json));
      else socket.write(Buffer.concat([json, Buffer.from("\n")]));
    };

    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length > 0) {
        let payload: Buffer;
        if (conn.framed) {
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
        if (frozen) continue;
        const parsed = JSON.parse(payload.toString()) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
        };
        if (parsed.method === "hello") {
          hellos += 1;
          const useFramed = parsed.params?.["framed"] === true;
          writeMessage({
            jsonrpc: "2.0",
            id: parsed.id,
            result: { generation: 1, framed: useFramed, core: { id: coreId, name: "test-core" } },
          });
          conn.framed = useFramed;
          continue;
        }
        if (parsed.method === "hang") continue;
        writeMessage({ jsonrpc: "2.0", id: parsed.id, result: { ok: parsed.method } });
      }
    });
  });

  server.listen(path);
  await once(server, "listening");
  servers.push(server);

  return {
    path,
    setCoreId(next) {
      coreId = next;
    },
    setFrozen(next) {
      frozen = next;
    },
    helloCount() {
      return hellos;
    },
    closeAll() {
      for (const conn of serverSockets) conn.socket.destroy();
    },
    sendNotificationToAll(method, params) {
      for (const conn of serverSockets) {
        if (conn.socket.destroyed) continue;
        const json = Buffer.from(
          JSON.stringify({ jsonrpc: "2.0", method, ...(params !== undefined && { params }) }),
        );
        if (conn.framed) conn.socket.write(encodeFrame(0, FRAME_KIND.DATA, json));
        else conn.socket.write(Buffer.concat([json, Buffer.from("\n")]));
      }
    },
  };
}

beforeEach(() => {
  root = mkdtempSync("/tmp/sigo-hc-recovery-");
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

describe("computeReconnectDelay", () => {
  test("按指数退避并封顶，且在上限内带随机抖动", () => {
    const min = [0, 1, 2, 3, 4, 5, 8].map((attempt) =>
      computeReconnectDelay(attempt, {
        baseDelayMs: 1_000,
        maxDelayMs: 30_000,
        jitterRatio: 0.25,
        random: () => 0,
      }),
    );
    const max = [0, 1, 2, 3, 4, 5, 8].map((attempt) =>
      computeReconnectDelay(attempt, {
        baseDelayMs: 1_000,
        maxDelayMs: 30_000,
        jitterRatio: 0.25,
        random: () => 1,
      }),
    );

    expect(min).toEqual([750, 1_500, 3_000, 6_000, 12_000, 22_500, 22_500]);
    expect(max).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);

    const mid = computeReconnectDelay(2, {
      baseDelayMs: 1_000,
      maxDelayMs: 30_000,
      jitterRatio: 0.25,
      random: () => 0.5,
    });
    expect(mid).toBe(3_500);
    expect(mid).toBeGreaterThan(min[2]!);
    expect(mid).toBeLessThan(max[2]!);
  });
});

describe("CoreRpcSession 心跳、主动探测、睡眠与代次", () => {
  test("持续无活动触发独立主动探测：存活保持会话，冻结探测超时才判失联", async () => {
    const core = await startControlledCore("core-hb-1");
    const heartbeats: CoreHeartbeatEvent[] = [];
    const session = await CoreRpcSession.connect(core.path, {
      requireFramed: true,
      generation: 3,
      idleHeartbeatMs: 70,
      probeTimeoutMs: 300,
      onHeartbeat: (event) => heartbeats.push(event),
    });

    try {
      expect(session.generation).toBe(3);
      // Wait for at least one idle active probe to succeed.
      await vi.waitFor(
        () => {
          expect(
            heartbeats.some((event) => event.outcome === "ok" && event.trigger === "idle"),
          ).toBe(true);
        },
        { timeout: 8_000 },
      );
      expect(session.state).toBe("open");
      expect(core.helloCount()).toBeGreaterThanOrEqual(2);

      // Once core is frozen, continued inactivity closes the session only after the independent probe times out.
      core.setFrozen(true);
      const closeError = await session.closed;
      expect(closeError).toBeInstanceOf(CoreSessionError);
      expect(closeError.stage).toBe("heartbeat");
      expect(closeError.code).toBe("timeout");
      expect(session.state).toBe("closed");
      expect(heartbeats.some((event) => event.outcome === "failed")).toBe(true);
    } finally {
      session.close();
    }
  });

  test("睡眠暂停期间不触发探测也不关闭，唤醒后立即主动复核", async () => {
    const core = await startControlledCore("core-sleep-1");
    const heartbeats: CoreHeartbeatEvent[] = [];
    const session = await CoreRpcSession.connect(core.path, {
      requireFramed: true,
      idleHeartbeatMs: 60,
      probeTimeoutMs: 90,
      onHeartbeat: (event) => heartbeats.push(event),
    });

    try {
      session.pauseHeartbeat();
      expect(session.paused).toBe(true);
      core.setFrozen(true);

      // Across multiple idle-probe intervals while paused for sleep, the session must not be marked lost.
      await new Promise((resolve) => setTimeout(resolve, 180));
      expect(session.state).toBe("open");
      expect(heartbeats).toHaveLength(0);

      // Resume check after unfreezing should immediately confirm liveness.
      core.setFrozen(false);
      await expect(session.resumeHeartbeat({ probe: true })).resolves.toBe(true);
      expect(session.paused).toBe(false);
      expect(session.state).toBe("open");
      expect(heartbeats.at(-1)).toMatchObject({ outcome: "ok", trigger: "wake" });

      // Pause again and wake while frozen: resume probe immediately detects loss.
      session.pauseHeartbeat();
      core.setFrozen(true);
      await expect(session.resumeHeartbeat({ probe: true })).resolves.toBe(false);
      const closeError = await session.closed;
      expect(closeError.stage).toBe("heartbeat");
      expect(closeError.code).toBe("timeout");
    } finally {
      session.close();
    }
  });

  test("主动探测发现 core 身份变化时明确报 identity_changed 并关闭旧会话", async () => {
    const core = await startControlledCore("core-v1");
    const heartbeats: CoreHeartbeatEvent[] = [];
    const session = await CoreRpcSession.connect(core.path, {
      requireFramed: true,
      generation: 1,
      onHeartbeat: (event) => heartbeats.push(event),
    });

    try {
      core.setCoreId("core-v2");
      await expect(session.probeNow("manual")).rejects.toSatisfy((error: unknown) => {
        return (
          error instanceof CoreIdentityChangedError &&
          error.stage === "identity" &&
          error.code === "identity_changed" &&
          error.expectedCoreId === "core-v1" &&
          error.actualCoreId === "core-v2"
        );
      });
      const closeError = await session.closed;
      expect(closeError.stage).toBe("identity");
      expect(closeError.code).toBe("identity_changed");
      expect(heartbeats.at(-1)).toMatchObject({ outcome: "identity_changed" });
    } finally {
      session.close();
    }
  });

  test("通知携带会话代次，会话关闭后旧代次消息不会再派发", async () => {
    const core = await startControlledCore("core-gen-1");
    const received: CoreSessionNotification[] = [];
    const session = await CoreRpcSession.connect(core.path, {
      requireFramed: true,
      generation: 7,
      onNotification: (notification) => received.push(notification),
    });

    core.sendNotificationToAll("event", { seq: 1, type: "status", terminal: "t1", data: {} });
    await vi.waitFor(() => {
      expect(received).toHaveLength(1);
    });
    expect(received[0]?.generation).toBe(7);

    session.close();
    core.sendNotificationToAll("event", { seq: 2, type: "status", terminal: "t1", data: {} });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(received).toHaveLength(1);
  });
});
