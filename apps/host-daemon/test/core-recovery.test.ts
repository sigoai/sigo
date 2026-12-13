import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { issueLocalOwnerToken, readLocalCredential } from "@sigo/access/server";
import {
  CORE_LOG_PATH,
  CORE_POWER_PATH,
  coreLogSchema,
  corePowerReplySchema,
} from "@sigo/environment/contract";
import { encodeFrame, FRAME_KIND } from "@sigo/hc-rpc";
import { terminalDirectorySchema } from "@sigo/terminals/contract";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { startHostDaemon, type HostDaemon } from "../src/daemon.ts";

// SIGO-257: Verify real local core disconnect recovery, sleep/wake re-verification, identity checks, and structured diagnostic logs across Host daemon's public HTTP boundary.

let root: string;
let hostDaemon: HostDaemon | undefined;
let server: Server | undefined;
const sockets = new Set<Socket>();

interface FakeRecoveryCore {
  readonly socketPath: string;
  setCoreId(id: string): void;
  dropNextHello(): Promise<void>;
  helloCount(): number;
  setTerminals(terminals: { address: string; name: string; state: "live" | "finished" }[]): void;
  closeAllConnections(): void;
  restart(): Promise<void>;
  stop(): Promise<void>;
}

async function startFakeRecoveryCore(
  socketPath: string,
  initialCoreId = "core-comp-1",
): Promise<FakeRecoveryCore> {
  let coreId = initialCoreId;
  let hellos = 0;
  let onDroppedHello: (() => void) | undefined;
  let terminals: { address: string; name: string; state: "live" | "finished" }[] = [
    { address: "t1", name: "shell", state: "live" },
  ];

  const listen = async () => {
    rmSync(socketPath, { force: true });
    const next = createServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
      socket.once("close", () => sockets.delete(socket));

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
          const req = JSON.parse(payload.toString()) as {
            id: number;
            method: string;
            params?: Record<string, unknown>;
          };
          if (req.method === "hello") {
            hellos += 1;
            if (onDroppedHello) {
              const dropped = onDroppedHello;
              onDroppedHello = undefined;
              dropped();
              continue;
            }
            const useFramed = req.params?.["framed"] === true;
            writeMessage({
              jsonrpc: "2.0",
              id: req.id,
              result: { generation: 1, framed: useFramed, core: { id: coreId, name: "comp-core" } },
            });
            framed = useFramed;
            continue;
          }
          if (req.method === "terminal.list") {
            writeMessage({ jsonrpc: "2.0", id: req.id, result: { terminals: [...terminals] } });
            continue;
          }
          if (req.method === "events.subscribe") {
            writeMessage({
              jsonrpc: "2.0",
              id: req.id,
              result: { channel: null, seq: 1, terminals: [...terminals] },
            });
            continue;
          }
          writeMessage({ jsonrpc: "2.0", id: req.id, result: {} });
        }
      });
    });
    next.listen(socketPath);
    await once(next, "listening");
    server = next;
  };

  const stop = async () => {
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    if (server) {
      const target = server;
      server = undefined;
      const closed = once(target, "close");
      target.close();
      await closed;
    }
  };

  await listen();

  return {
    socketPath,
    setCoreId(next) {
      coreId = next;
    },
    dropNextHello() {
      return new Promise<void>((resolve) => {
        onDroppedHello = resolve;
      });
    },
    helloCount() {
      return hellos;
    },
    setTerminals(next) {
      terminals = next;
    },
    closeAllConnections() {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
    },
    async restart() {
      await stop();
      await listen();
    },
    stop,
  };
}

async function ownerApi(stateDirectory: string, started: HostDaemon) {
  const origin = `http://127.0.0.1:${started.port}`;
  const credential = readLocalCredential(stateDirectory);
  if (!credential) throw new Error("Local owner credential is missing.");
  const redeemed = await fetch(new URL("/api/local/session", origin), {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json", Connection: "close" },
    body: JSON.stringify({ token: issueLocalOwnerToken(credential) }),
  });
  const cookie = redeemed.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  return async (path: string, body: object = {}) => {
    const response = await fetch(new URL(path, origin), {
      method: "POST",
      // Each request uses a fresh connection so the fake heartbeat clock cannot affect HTTP reuse.
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        Connection: "close",
        Cookie: cookie,
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
}

/**
 * Repeatedly call `read` until `done` holds, returning that result. No custom timeout: returns as soon as
 * the condition holds, and relies on the test timeout if the state is never reached.
 */
async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    await delay(20);
  }
}

beforeEach(() => {
  root = mkdtempSync("/tmp/sigo-comp-recovery-");
  vi.stubEnv("XDG_RUNTIME_DIR", root);
  vi.stubEnv("XDG_STATE_HOME", root);
  vi.stubEnv("HC_SESSION", undefined);
  vi.stubEnv("SIGO_CORE_IDLE_HEARTBEAT_MS", "90");
  vi.stubEnv("SIGO_CORE_PROBE_TIMEOUT_MS", "120");
  vi.stubEnv("SIGO_CORE_RECONNECT_BASE_MS", "50");
  vi.stubEnv("SIGO_CORE_RECONNECT_MAX_MS", "160");
});

afterEach(async () => {
  vi.useRealTimers();
  await hostDaemon?.stop();
  hostDaemon = undefined;
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  if (server) {
    const target = server;
    server = undefined;
    const closed = once(target, "close");
    target.close();
    await closed;
  }
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

test("POST /api/core/power replaces a pre-suspend probe with one wake recheck", async () => {
  const heartbeatMs = 90;
  const probeTimeoutMs = 2_000;
  vi.stubEnv("SIGO_CORE_IDLE_HEARTBEAT_MS", String(heartbeatMs));
  vi.stubEnv("SIGO_CORE_PROBE_TIMEOUT_MS", String(probeTimeoutMs));
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const socketPath = join(root, "core.sock");
  const core = await startFakeRecoveryCore(socketPath, "core-power-comp");
  vi.stubEnv("HC_SOCKET", socketPath);
  const state = join(root, "state");
  const started = await startHostDaemon({ host: "desktop", stateDirectory: state, port: 0 });
  if (started.kind !== "started") throw new Error("Host daemon already running.");
  hostDaemon = started.hostDaemon;
  const api = await ownerApi(state, hostDaemon);

  // Invalid parameters return 400.
  const invalid = await api(CORE_POWER_PATH, { event: "reboot", at: Date.now() });
  expect(invalid).toEqual({ status: 400, body: { error: "invalid_request" } });

  // Establish connection.
  const first = await api("/api/terminals");
  expect(first.status).toBe(200);
  const initialGen = terminalDirectorySchema.parse(first.body).coreStatus?.generation ?? 0;
  expect(initialGen).toBeGreaterThanOrEqual(1);
  const initialHellos = core.helloCount();

  // An idle probe has reached the core, but its reply is lost when the machine goes to sleep.
  const droppedHello = core.dropNextHello();
  await vi.advanceTimersByTimeAsync(heartbeatMs);
  await droppedHello;

  const suspended = await api(CORE_POWER_PATH, { event: "suspend", at: Date.now() });
  expect(suspended.status).toBe(200);
  expect(corePowerReplySchema.parse(suspended.body)).toEqual({ ok: true, state: "suspended" });
  // Cross multiple idle intervals while paused, stopping just before the old probe deadline.
  await vi.advanceTimersByTimeAsync(probeTimeoutMs - 1);

  const readLog = async () => coreLogSchema.parse((await api(CORE_LOG_PATH)).body).entries;
  const log = await readLog();
  const suspendedAt = log.findIndex((entry) => entry.code === "power_suspend");
  expect(suspendedAt).toBeGreaterThanOrEqual(0);
  expect(log.slice(suspendedAt).filter((entry) => entry.kind === "unreachable")).toEqual([]);
  expect(core.helloCount()).toBe(initialHellos + 1);

  const resuming = api(CORE_POWER_PATH, { event: "resume", at: Date.now() });
  // Observe wake dispatch before allowing the old handshake deadline to elapse.
  await until(readLog, (entries) => entries.some((entry) => entry.code === "power_resume"));
  await vi.advanceTimersByTimeAsync(1);
  const resumed = await resuming;
  expect(resumed.status).toBe(200);
  expect(corePowerReplySchema.parse(resumed.body)).toEqual({ ok: true, state: "probing" });

  const wakeLog = (await readLog()).slice(suspendedAt);
  const afterResume = await api("/api/terminals");
  expect(afterResume.status).toBe(200);
  expect(terminalDirectorySchema.parse(afterResume.body).coreStatus?.generation).toBe(initialGen);
  expect(core.helloCount()).toBe(initialHellos + 2);
  expect(wakeLog.filter((entry) => entry.kind === "unreachable")).toEqual([]);
  expect(wakeLog.filter((entry) => entry.stage === "heartbeat" && entry.outcome === "ok")).toEqual([
    expect.objectContaining({ generation: initialGen }),
  ]);
});

test("core 关闭与重启后自动恢复推进代次，连接日志结构化记录阶段与结果", async () => {
  const socketPath = join(root, "core-restart.sock");
  const core = await startFakeRecoveryCore(socketPath, "core-restart-comp");
  vi.stubEnv("HC_SOCKET", socketPath);
  const state = join(root, "state");
  const started = await startHostDaemon({ host: "desktop", stateDirectory: state, port: 0 });
  if (started.kind !== "started") throw new Error("Host daemon already running.");
  hostDaemon = started.hostDaemon;
  const api = await ownerApi(state, hostDaemon);

  const first = await api("/api/terminals");
  expect(first.status).toBe(200);
  const firstDir = terminalDirectorySchema.parse(first.body);
  const gen1 = firstDir.coreStatus?.generation ?? 0;

  // Stop core to simulate connection close: wait until Host daemon reports unavailable (condition-based, not fixed delay).
  await core.stop();
  const lost = await until(
    () => api("/api/terminals"),
    (reply) => reply.status === 503,
  );
  expect(lost).toEqual({ status: 503, body: { error: "core_unavailable" } });

  // Restart core with the same identity; automatically reconnect with backoff and recover.
  core.setTerminals([
    { address: "t1", name: "shell", state: "live" },
    { address: "t2", name: "restarted", state: "live" },
  ]);
  await core.restart();

  // Directory returns after backoff reconnect recovers (wait on state: delayed backoff timers under load only add extra polls).
  const back = await until(
    () => api("/api/terminals"),
    (reply) => reply.status === 200,
  );
  const backDir = terminalDirectorySchema.parse(back.body);
  expect(backDir.coreStatus?.generation).toBeGreaterThan(gen1);
  expect(backDir.cores[0]?.terminals).toHaveLength(2);

  const logs = coreLogSchema.parse((await api(CORE_LOG_PATH)).body).entries;
  expect(logs.some((entry) => entry.stage === "close")).toBe(true);
  expect(logs.some((entry) => entry.outcome === "recovered")).toBe(true);
  expect(logs.every((entry) => entry.scope === "local_core")).toBe(true);
});
