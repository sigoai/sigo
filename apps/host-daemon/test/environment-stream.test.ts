import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

import { issueLocalOwnerToken, readLocalCredential } from "@sigo/access/server";
import {
  applyEnvironmentStreamEvent,
  ENVIRONMENT_STREAM_PATH,
  environmentStreamEventSchema,
  readEnvironmentStreamEvents,
  type EnvironmentProjectionState,
  type EnvironmentStreamEvent,
} from "@sigo/environment/contract";
import { CoreSessions } from "@sigo/environment/server";
import { encodeFrame, FRAME_KIND } from "@sigo/hc-rpc";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { startHostDaemon, type HostDaemon } from "../src/daemon.ts";
import { handleEnvironmentStream } from "../src/environment-stream.ts";
import { readOnChange, TopicReplay } from "../src/topic-replay.ts";
import type { WorkbenchAccess } from "../src/workbench.ts";

let root: string;
let hostDaemon: HostDaemon | undefined;
let server: Server | undefined;
const sockets = new Set<Socket>();

interface FakeTerminal {
  address: string;
  name: string | null;
  title?: string;
  state: "live" | "finished";
  exit_code?: number | null;
  finished_ms?: number | null;
}

async function startFakeStreamCore(socketPath: string) {
  let framedConnections = 0;
  let subscribeCalls = 0;
  let nextChannel = 1;
  let seq = 1;
  const terminals: FakeTerminal[] = [{ address: "t1", name: "shell", state: "live" }];
  let activeSocket: Socket | undefined;
  let activeEventChannel: number | undefined;

  server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => sockets.delete(socket));

    let framed = false;
    let buf: Buffer = Buffer.alloc(0);

    const sendFrame = (ch: number, kind: number, payload: Buffer) => {
      if (!socket.destroyed) socket.write(encodeFrame(ch, kind, payload));
    };
    const reply = (id: number, result: unknown) => {
      const json = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, result }));
      if (framed) sendFrame(0, FRAME_KIND.DATA, json);
      else socket.write(Buffer.concat([json, Buffer.from("\n")]));
    };

    socket.on("data", (chunk: Buffer) => {
      buf = buf.length > 0 ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length > 0) {
        let payload: Buffer;
        if (framed) {
          if (buf.length < 9) return;
          const ch = buf.readUInt32LE(0);
          const kind = buf.readUInt8(4);
          const len = buf.readUInt32LE(5);
          if (buf.length < 9 + len) return;
          payload = buf.subarray(9, 9 + len);
          buf = buf.subarray(9 + len);
          if (kind === FRAME_KIND.CLOSE) {
            if (activeEventChannel === ch) activeEventChannel = undefined;
            continue;
          }
          if (ch !== 0 || kind !== FRAME_KIND.DATA) continue;
        } else {
          const nl = buf.indexOf(10);
          if (nl < 0) return;
          payload = buf.subarray(0, nl);
          buf = buf.subarray(nl + 1);
        }

        const req = JSON.parse(payload.toString()) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
        };
        if (req.method === "hello") {
          const wantFramed = req.params?.["framed"] === true;
          reply(req.id, {
            generation: 1,
            framed: wantFramed,
            core: { id: "core-stream-1", name: "mac" },
          });
          framed = wantFramed;
          if (framed) {
            framedConnections += 1;
            activeSocket = socket;
          }
          continue;
        }
        if (req.method === "events.subscribe") {
          subscribeCalls += 1;
          const ch = framed ? nextChannel++ : null;
          if (ch !== null) activeEventChannel = ch;
          reply(req.id, { channel: ch, seq, terminals: terminals.map((t) => ({ ...t })) });
          continue;
        }
        if (req.method === "terminal.list") {
          reply(req.id, { terminals: terminals.map((t) => ({ ...t })), machines: [] });
          continue;
        }
        reply(req.id, {});
      }
    });
  });

  server.listen(socketPath);
  await once(server, "listening");

  return {
    pushEvent(type: string, terminal: string, data: unknown) {
      if (!activeSocket || activeEventChannel === undefined) {
        throw new Error("No active event channel");
      }
      seq += 1;
      if (type === "created" && typeof data === "object" && data !== null) {
        terminals.push(data as FakeTerminal);
      } else if (type === "removed") {
        const index = terminals.findIndex((t) => t.address === terminal);
        if (index >= 0) terminals.splice(index, 1);
      } else if (type === "title" && typeof data === "object" && data !== null && "title" in data) {
        const found = terminals.find((t) => t.address === terminal);
        if (found) found.title = (data as { title: string }).title;
      } else if (
        type === "foreground" &&
        typeof data === "object" &&
        data !== null &&
        "cwd" in data
      ) {
        const found = terminals.find((t) => t.address === terminal);
        if (found) (found as FakeTerminal & { cwd?: string }).cwd = (data as { cwd: string }).cwd;
      }
      activeSocket.write(
        encodeFrame(
          activeEventChannel,
          FRAME_KIND.DATA,
          Buffer.from(
            `${JSON.stringify({
              jsonrpc: "2.0",
              method: "event",
              params: { seq, type, terminal, data },
            })}\n`,
          ),
        ),
      );
    },
    closeEventChannelOnly() {
      if (!activeSocket || activeEventChannel === undefined) {
        throw new Error("No active event channel");
      }
      const ch = activeEventChannel;
      activeEventChannel = undefined;
      activeSocket.write(encodeFrame(ch, FRAME_KIND.CLOSE, Buffer.alloc(0)));
    },
    stats() {
      return { framedConnections, subscribeCalls };
    },
  };
}

async function openOwnerCookie(stateDirectory: string, started: HostDaemon) {
  const origin = `http://127.0.0.1:${started.port}`;
  const credential = readLocalCredential(stateDirectory);
  if (!credential) throw new Error("Missing local credential.");
  const redeemed = await fetch(new URL("/api/local/session", origin), {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token: issueLocalOwnerToken(credential) }),
  });
  const cookie = redeemed.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  return { origin, cookie };
}

async function* decodeChunks(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      yield decoder.decode(value, { stream: true });
    }
    const tail = decoder.decode();
    if (tail) yield tail;
  } finally {
    reader.releaseLock();
  }
}

beforeEach(() => {
  root = mkdtempSync("/tmp/sigo-env-stream-");
  vi.stubEnv("XDG_RUNTIME_DIR", root);
  vi.stubEnv("XDG_STATE_HOME", root);
  vi.stubEnv("HC_SESSION", undefined);
});

afterEach(async () => {
  await hostDaemon?.stop();
  hostDaemon = undefined;
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  if (server) {
    const closing = server;
    server = undefined;
    const closed = once(closing, "close");
    closing.close();
    await closed;
  }
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("Host daemon /api/environment/stream", () => {
  test("首帧返回带版本快照、推送增量，事件流中断保留目录并重订阅，客户端重连从新快照恢复", async () => {
    const socketPath = join(root, "core.sock");
    const core = await startFakeStreamCore(socketPath);
    vi.stubEnv("HC_SOCKET", socketPath);
    const stateDir = join(root, "state");
    const started = await startHostDaemon({ host: "desktop", stateDirectory: stateDir, port: 0 });
    if (started.kind !== "started") throw new Error("Host daemon already running.");
    hostDaemon = started.hostDaemon;
    const { origin, cookie } = await openOwnerCookie(stateDir, hostDaemon);

    const abort1 = new AbortController();
    const res1 = await fetch(new URL(ENVIRONMENT_STREAM_PATH, origin), {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: "{}",
      signal: abort1.signal,
    });
    expect(res1.status).toBe(200);
    expect(res1.body).toBeTruthy();

    const iter1 = readEnvironmentStreamEvents(decodeChunks(res1.body!.getReader()));
    const first = (await iter1.next()).value;
    expect(first?.kind).toBe("snapshot");
    let projected: EnvironmentProjectionState | undefined;
    projected = applyEnvironmentStreamEvent(projected, first!).state;
    expect(projected?.revision).toBeGreaterThanOrEqual(1);
    expect(projected?.directory.cores[0]?.terminals.map((t) => t.address)).toEqual(["t1"]);

    // Push terminal created and finished events.
    core.pushEvent("created", "t2", { address: "t2", name: "runner", state: "live" });
    let nextEvent = (await iter1.next()).value!;
    projected = applyEnvironmentStreamEvent(projected, nextEvent).state;
    expect(projected?.directory.cores[0]?.terminals.map((t) => t.address)).toEqual(["t1", "t2"]);

    core.pushEvent("finished", "t2", { exit_code: 9, finished_ms: 12_345 });
    nextEvent = (await iter1.next()).value!;
    projected = applyEnvironmentStreamEvent(projected, nextEvent).state;
    expect(projected?.directory.cores[0]?.terminals.find((t) => t.address === "t2")).toMatchObject({
      state: "finished",
      exitCode: 9,
      finishedAt: 12_345,
    });

    // Close only the event channel: emit syncing status while preserving directory, then auto-resubscribe on the same session to recover fresh.
    core.closeEventChannelOnly();
    let syncingEvent: Extract<EnvironmentStreamEvent, { kind: "status" }> | undefined;
    let syncingTerminalCount = 0;
    let recoveredEvent: Extract<EnvironmentStreamEvent, { kind: "snapshot" }> | undefined;
    for (let i = 0; i < 6 && !recoveredEvent; i += 1) {
      const ev = (await iter1.next()).value;
      if (!ev) break;
      projected = applyEnvironmentStreamEvent(projected, ev).state;
      if (ev.kind === "status" && ev.freshness === "syncing") {
        syncingEvent = ev;
        syncingTerminalCount = projected?.directory.cores[0]?.terminals.length ?? 0;
      }
      if (ev.kind === "snapshot" && ev.reason === "resync") {
        recoveredEvent = ev;
      }
    }
    expect(syncingEvent?.localCore.state).toBe("connected");
    expect(syncingTerminalCount).toBeGreaterThanOrEqual(2);
    expect(recoveredEvent?.localCore.freshness).toBe("fresh");
    expect(core.stats().framedConnections).toBe(1);

    // Client disconnects and reconnects: first frame immediately delivers the latest full snapshot.
    abort1.abort();
    await iter1.return(undefined).catch(() => undefined);

    const abort2 = new AbortController();
    const res2 = await fetch(new URL(ENVIRONMENT_STREAM_PATH, origin), {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: "{}",
      signal: abort2.signal,
    });
    expect(res2.status).toBe(200);
    const iter2 = readEnvironmentStreamEvents(decodeChunks(res2.body!.getReader()));
    const reconnectedFirst = (await iter2.next()).value;
    expect(reconnectedFirst).toMatchObject({
      kind: "snapshot",
      reason: "initial",
    });
    const reconnectedAddresses =
      reconnectedFirst?.kind === "snapshot"
        ? reconnectedFirst.directory.cores[0]?.terminals.map((t) => t.address)
        : [];
    expect(reconnectedAddresses).toContain("t2");
    abort2.abort();
    await iter2.return(undefined).catch(() => undefined);
  });

  test("消费落后触发服务端主动补发 lagged 快照收敛，且 Access 撤销立即终止流", async () => {
    const socketPath = join(root, "core-lag.sock");
    const core = await startFakeStreamCore(socketPath);
    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-lag-1",
      environmentName: () => "Mac",
    });
    const projection = sessions.projection!;

    let sessionActive = true;
    const watchers = new Set<AbortController>();
    const access: WorkbenchAccess = {
      controlScopeId: "device-1",
      holder: () => ({ kind: "device", name: "iPhone" }),
      active: () => sessionActive,
      mayControl: () => true,
      authorize: (_purpose, body) =>
        typeof body === "object" && body !== null && "validProof" in body
          ? undefined
          : "invalid_proof",
      watch(controller) {
        watchers.add(controller);
        return () => watchers.delete(controller);
      },
    };

    try {
      // Missing a valid directory proof is immediately rejected with 403.
      const refused = await handleEnvironmentStream(
        { method: "POST", path: ENVIRONMENT_STREAM_PATH, json: async () => ({}) },
        projection,
        access,
      );
      expect(refused.status).toBe(403);

      // Open stream with a valid proof: set tiny high-water mark and backlog limit to induce a lagging slow consumer.
      const response = await handleEnvironmentStream(
        { method: "POST", path: ENVIRONMENT_STREAM_PATH, json: async () => ({ validProof: true }) },
        projection,
        access,
        { highWaterBytes: 1, maxPendingEvents: 2, heartbeatMs: 0 },
      );
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();

      // Pause reading (so the initial frame pushes desiredSize <= 0), then burst unthrottled 0ms foreground deltas beyond maxPendingEvents.
      for (let i = 1; i <= 8; i += 1) {
        core.pushEvent("foreground", "t1", { cwd: `/burst-${i}` });
      }
      await new Promise((resolve) => setTimeout(resolve, 60));

      // Resume reading: expect the initial snapshot followed by a server-coalesced lagged snapshot converging to /burst-8.
      const events: EnvironmentStreamEvent[] = [];
      const decoder = new TextDecoder();
      let buf = "";
      while (events.length < 2) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (line) events.push(environmentStreamEventSchema.parse(JSON.parse(line)));
        }
      }

      expect(events[0]?.kind).toBe("snapshot");
      const lagged = events.find(
        (e): e is Extract<EnvironmentStreamEvent, { kind: "snapshot" }> =>
          e.kind === "snapshot" && e.reason === "lagged",
      );
      expect(lagged).toBeDefined();
      expect(lagged?.directory.cores[0]?.terminals.find((t) => t.address === "t1")?.cwd).toBe(
        "/burst-8",
      );

      // Simulate Access revoking the device session: abort immediately and close the stream.
      sessionActive = false;
      for (const watcher of watchers) watcher.abort();
      const afterRevoke = await reader.read();
      expect(afterRevoke.done).toBe(true);
    } finally {
      sessions.close();
    }
  });

  test("suppresses spinner-only title bursts over /api/environment/stream and coalesces rapid real title bursts to leading + 200ms trailing", async () => {
    const socketPath = join(root, "core-title-stream.sock");
    const core = await startFakeStreamCore(socketPath);
    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-title-stream-1",
      environmentName: () => "Mac",
    });
    const projection = sessions.projection!;
    const controller = new AbortController();
    const access: WorkbenchAccess = {
      controlScopeId: "owner-1",
      holder: () => ({ kind: "computer" }),
      active: () => !controller.signal.aborted,
      mayControl: () => true,
      authorize: () => undefined,
      watch(c) {
        const abort = () => c.abort();
        controller.signal.addEventListener("abort", abort, { once: true });
        return () => controller.signal.removeEventListener("abort", abort);
      },
    };

    try {
      const response = await handleEnvironmentStream(
        { method: "POST", path: ENVIRONMENT_STREAM_PATH, json: async () => ({}) },
        projection,
        access,
        { heartbeatMs: 0 },
      );
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      const events: EnvironmentStreamEvent[] = [];

      const pump = (async () => {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            if (line) events.push(environmentStreamEventSchema.parse(JSON.parse(line)));
          }
        }
      })();

      await expect.poll(() => events.length).toBe(1);
      expect(events[0]?.kind).toBe("snapshot");

      // Leading edge (0 ms): first real title arrives immediately with spinner stripped.
      core.pushEvent("title", "t1", { title: "✳ Task alpha" });
      await expect.poll(() => events.length).toBe(2);
      expect(events[1]).toMatchObject({
        kind: "delta",
        upserts: [{ address: "t1", title: "Task alpha" }],
      });

      // Wait out the 200 ms cooldown, then send 10 spinner frames: 0 stream frames emitted.
      await new Promise((resolve) => setTimeout(resolve, 230));
      for (const spinner of ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]) {
        core.pushEvent("title", "t1", { title: `${spinner} Task alpha` });
      }
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(events).toHaveLength(2);

      // Burst 8 distinct real titles rapidly: only Leading (burst-1) + Trailing (burst-8) arrive.
      for (let i = 1; i <= 8; i += 1) {
        core.pushEvent("title", "t1", { title: `✳ burst-${i} ⠋` });
      }
      await expect.poll(() => events.length, { timeout: 2_000 }).toBe(4);
      expect(events[2]).toMatchObject({
        kind: "delta",
        upserts: [{ address: "t1", title: "burst-1" }],
      });
      expect(events[3]).toMatchObject({
        kind: "delta",
        upserts: [{ address: "t1", title: "burst-8" }],
      });

      controller.abort();
      await pump;
    } finally {
      controller.abort();
      sessions.close();
    }
  });
});

test("overlapping subscribers share one ordered read and observe invalidation during the opening read", async () => {
  let resolveInitial!: (value: number) => void;
  const initial = new Promise<number>((resolve) => {
    resolveInitial = resolve;
  });
  const controller = new AbortController();
  const read = vi.fn<() => Promise<number>>().mockReturnValueOnce(initial).mockResolvedValue(2);
  let invalidate: () => void = () => {};
  const source = {
    open(signal: AbortSignal) {
      return readOnChange(signal, read, (notify) => {
        invalidate = notify;
        return () => {};
      });
    },
  };
  const topic = new TopicReplay<number>();
  const first = topic.subscribe(source, controller.signal);
  const second = topic.subscribe(source, controller.signal);
  try {
    const opening = [first.next(), second.next()] as const;
    await expect.poll(() => read.mock.calls.length).toBe(1);
    invalidate();
    resolveInitial(1);
    const [a, b] = await Promise.all(opening);
    expect(a.value).toBe(b.value);
    expect(a.value).toMatchObject({ cursor: { seq: 1 }, value: 1 });
    const [nextA, nextB] = await Promise.all([first.next(), second.next()]);
    expect(nextA.value).toBe(nextB.value);
    expect(nextA.value).toMatchObject({ cursor: { seq: 2 }, value: 2 });
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    controller.abort();
    await Promise.all([first.return(undefined), second.return(undefined)]);
  }
});
