import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

import { encodeFrame, FRAME_KIND } from "@sigo/hc-rpc";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { CoreLog } from "./core-log.ts";
import { LocalCoreSessionManager } from "./local-core-manager.ts";

let root: string;
const servers = new Set<Server>();
const sockets = new Set<Socket>();

interface MockCore {
  readonly path: string;
  setCoreId(id: string): void;
  setFrozen(frozen: boolean): void;
  setTerminals(terminals: { address: string; name: string; state: "live" | "finished" }[]): void;
  closeAllConnections(): void;
  restart(): Promise<void>;
  stop(): Promise<void>;
}

async function startMockCore(path: string, initialCoreId = "core-alpha"): Promise<MockCore> {
  let coreId = initialCoreId;
  let frozen = false;
  let terminals: { address: string; name: string; state: "live" | "finished" }[] = [
    { address: "t1", name: "shell", state: "live" },
  ];
  const active = new Set<Socket>();
  let server: Server | undefined;

  const listen = async () => {
    rmSync(path, { force: true });
    const next = createServer((socket) => {
      sockets.add(socket);
      active.add(socket);
      socket.on("error", () => socket.destroy());
      socket.once("close", () => {
        sockets.delete(socket);
        active.delete(socket);
      });

      let framed = false;
      let pending: Buffer = Buffer.alloc(0);
      const writeMessage = (payload: object) => {
        if (socket.destroyed) return;
        const json = Buffer.from(JSON.stringify(payload));
        if (framed) socket.write(encodeFrame(0, FRAME_KIND.DATA, json));
        else socket.write(Buffer.concat([json, Buffer.from("\n")]));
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
          if (frozen) continue;
          const req = JSON.parse(payload.toString()) as {
            id: number;
            method: string;
            params?: Record<string, unknown>;
          };
          if (req.method === "hello") {
            const useFramed = req.params?.["framed"] === true;
            writeMessage({
              jsonrpc: "2.0",
              id: req.id,
              result: { generation: 1, framed: useFramed, core: { id: coreId, name: "mock" } },
            });
            framed = useFramed;
            continue;
          }
          if (req.method === "terminal.list") {
            writeMessage({ jsonrpc: "2.0", id: req.id, result: { terminals: [...terminals] } });
            continue;
          }
          writeMessage({ jsonrpc: "2.0", id: req.id, result: {} });
        }
      });
    });
    next.listen(path);
    await once(next, "listening");
    servers.add(next);
    server = next;
  };

  const closeServer = async () => {
    for (const socket of active) socket.destroy();
    active.clear();
    if (server) {
      const target = server;
      server = undefined;
      servers.delete(target);
      const closed = once(target, "close");
      target.close();
      await closed;
    }
  };

  await listen();

  return {
    path,
    setCoreId(next) {
      coreId = next;
    },
    setFrozen(next) {
      frozen = next;
    },
    setTerminals(next) {
      terminals = next;
    },
    closeAllConnections() {
      for (const socket of active) socket.destroy();
      active.clear();
    },
    async restart() {
      await closeServer();
      await listen();
    },
    stop: closeServer,
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error("Timed out waiting for condition.");
}

beforeEach(() => {
  root = mkdtempSync("/tmp/sigo-env-manager-");
});

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await Promise.all(
    [...servers].map(async (server) => {
      servers.delete(server);
      const closed = once(server, "close");
      server.close();
      await closed;
    }),
  );
  rmSync(root, { recursive: true, force: true });
});

describe("LocalCoreSessionManager 自动恢复状态机", () => {
  test("连接关闭立即进入重连，按有上限带抖动退避恢复并推进会话代次", async () => {
    const socketPath = join(root, "core.sock");
    const core = await startMockCore(socketPath, "core-restart-1");
    const log = new CoreLog();
    const manager = new LocalCoreSessionManager({
      idleHeartbeatMs: 5_000,
      probeTimeoutMs: 120,
      reconnectBaseDelayMs: 40,
      reconnectMaxDelayMs: 120,
      reconnectJitterRatio: 0.25,
      random: () => 0.5,
      onDiagnostic: (event) => log.record(event),
    });

    try {
      const initial = await manager.readDirectory(socketPath);
      expect(initial.status.state).toBe("connected");
      expect(initial.status.generation).toBe(1);

      // Simulate core stopping and closing the connection: should immediately enter reconnecting and record nextRetryAt.
      await core.stop();
      await waitFor(() => manager.status(socketPath)?.state === "reconnecting");
      const reconnecting = manager.status(socketPath);
      expect(reconnecting?.nextRetryAt).not.toBeNull();
      expect(reconnecting?.lastErrorStage).toBe("stream");
      expect(reconnecting?.lastErrorCode).toBe("closed");

      // Restart core with the same identity: automatic backoff reconnect advances session generation.
      core.setTerminals([
        { address: "t1", name: "shell", state: "live" },
        { address: "t2", name: "after-restart", state: "live" },
      ]);
      await core.restart();
      await waitFor(() => manager.status(socketPath)?.state === "connected");
      const recovered = manager.status(socketPath);
      expect(recovered?.generation).toBeGreaterThanOrEqual(2);
      expect(recovered?.attempt).toBe(0);
      expect(recovered?.nextRetryAt).toBeNull();
      expect(recovered?.lastRecoveredAt).not.toBeNull();

      // Log should distinguish close, connect failure/retry, and recovered.
      const entries = log.entries();
      expect(entries.some((entry) => entry.stage === "close")).toBe(true);
      expect(entries.some((entry) => entry.outcome === "recovered")).toBe(true);
    } finally {
      manager.close();
    }
  });

  test("冻结 core 经空闲独立探测确认失联，解冻后自动恢复", async () => {
    const socketPath = join(root, "core-freeze.sock");
    const core = await startMockCore(socketPath, "core-freeze-1");
    const log = new CoreLog();
    const manager = new LocalCoreSessionManager({
      idleHeartbeatMs: 60,
      probeTimeoutMs: 90,
      reconnectBaseDelayMs: 40,
      reconnectMaxDelayMs: 120,
      onDiagnostic: (event) => log.record(event),
    });

    try {
      await manager.readDirectory(socketPath);
      expect(manager.status(socketPath)?.state).toBe("connected");

      // Freeze core without closing socket: idle heartbeat probe timeout should trigger reconnecting.
      core.setFrozen(true);
      await waitFor(() => manager.status(socketPath)?.state === "reconnecting");
      expect(manager.status(socketPath)?.lastErrorStage).toBe("heartbeat");
      expect(manager.status(socketPath)?.lastErrorCode).toBe("timeout");
      expect(
        log.entries().some((entry) => entry.stage === "heartbeat" && entry.code === "timeout"),
      ).toBe(true);

      // Automatically recovers and advances generation after unfreezing.
      core.setFrozen(false);
      await waitFor(() => manager.status(socketPath)?.state === "connected");
      expect(manager.status(socketPath)?.generation).toBeGreaterThanOrEqual(2);
    } finally {
      manager.close();
    }
  });

  test("系统睡眠期间不计连续失败，唤醒后立即主动复核并快速恢复", async () => {
    const socketPath = join(root, "core-power.sock");
    const core = await startMockCore(socketPath, "core-power-1");
    const manager = new LocalCoreSessionManager({
      idleHeartbeatMs: 50,
      probeTimeoutMs: 80,
      reconnectBaseDelayMs: 500,
      reconnectMaxDelayMs: 2_000,
    });

    try {
      await manager.readDirectory(socketPath);
      expect(manager.status(socketPath)?.state).toBe("connected");

      // During system suspend, even prolonged core freeze must not mark unreachable or increment attempt.
      await manager.notifyPower("suspend", Date.now());
      expect(manager.status(socketPath)?.suspended).toBe(true);
      core.setFrozen(true);
      await new Promise((resolve) => setTimeout(resolve, 180));
      expect(manager.status(socketPath)?.state).toBe("connected");
      expect(manager.status(socketPath)?.attempt).toBe(0);

      // Unfreeze core before resume: resume recheck passes immediately with unchanged session generation.
      core.setFrozen(false);
      await manager.notifyPower("resume", Date.now());
      expect(manager.status(socketPath)?.suspended).toBe(false);
      expect(manager.status(socketPath)?.state).toBe("connected");
      expect(manager.status(socketPath)?.generation).toBe(1);

      // Suspend again while core restarts; on resume, recheck immediately and reconnect without sleep penalty.
      await manager.notifyPower("suspend", Date.now());
      core.closeAllConnections();
      // Wait for session close handling (disconnect during sleep is recorded as reconnecting with no backoff), not a fixed duration.
      await waitFor(() => manager.status(socketPath)?.state === "reconnecting");
      expect(manager.status(socketPath)?.attempt).toBe(0);
      expect(manager.status(socketPath)?.nextRetryAt).toBeNull();

      await manager.notifyPower("resume", Date.now());
      await waitFor(() => manager.status(socketPath)?.state === "connected");
      expect(manager.status(socketPath)?.generation).toBeGreaterThanOrEqual(2);
    } finally {
      manager.close();
    }
  });

  test("重连遇到 core 身份变化时拒绝静默当旧 core，发出 identity 阶段事件并清空旧缓存", async () => {
    const socketPath = join(root, "core-id.sock");
    const core = await startMockCore(socketPath, "core-old-id");
    const log = new CoreLog();
    const identityEvents: { expectedCoreId: string; actualCoreId: string | undefined }[] = [];
    const manager = new LocalCoreSessionManager({
      idleHeartbeatMs: 5_000,
      probeTimeoutMs: 100,
      reconnectBaseDelayMs: 30,
      reconnectMaxDelayMs: 100,
      onDiagnostic: (event) => log.record(event),
      onIdentityChanged: (event) =>
        identityEvents.push({
          expectedCoreId: event.expectedCoreId,
          actualCoreId: event.actualCoreId,
        }),
    });

    try {
      await manager.readDirectory(socketPath);
      expect(manager.status(socketPath)?.state).toBe("connected");

      // Restart with a changed core identity.
      core.setCoreId("core-new-id");
      await core.restart();

      await waitFor(() => identityEvents.length > 0);
      expect(identityEvents[0]).toEqual({
        expectedCoreId: "core-old-id",
        actualCoreId: "core-new-id",
      });
      expect(manager.status(socketPath)?.state).toBe("unreachable");
      expect(manager.status(socketPath)?.lastErrorStage).toBe("identity");
      expect(manager.status(socketPath)?.lastErrorCode).toBe("identity_changed");
      expect(
        log
          .entries()
          .some((entry) => entry.stage === "identity" && entry.code === "identity_changed"),
      ).toBe(true);
      // Must not silently expose the new core as the old coreId.
      expect(manager.getOpenByCoreId([socketPath], "core-old-id")).toBeUndefined();
      expect(manager.getOpenByCoreId([socketPath], "core-new-id")).toBeUndefined();
    } finally {
      manager.close();
    }
  });

  test("连续多次重连失败后持续按退避排程，恢复后无需外部触发即可自动连回", async () => {
    const socketPath = join(root, "core-multi-retry.sock");
    const core = await startMockCore(socketPath, "core-multi-1");
    const manager = new LocalCoreSessionManager({
      idleHeartbeatMs: 5_000,
      probeTimeoutMs: 100,
      reconnectBaseDelayMs: 30,
      reconnectMaxDelayMs: 60,
      reconnectJitterRatio: 0,
    });

    try {
      await manager.readDirectory(socketPath);
      expect(manager.status(socketPath)?.state).toBe("connected");

      await core.stop();
      await waitFor(() => (manager.status(socketPath)?.attempt ?? 0) >= 3);
      expect(manager.status(socketPath)?.state).toBe("reconnecting");

      await core.restart();
      await waitFor(() => manager.status(socketPath)?.state === "connected");
      expect(manager.status(socketPath)?.attempt).toBe(0);
    } finally {
      manager.close();
    }
  });
});
