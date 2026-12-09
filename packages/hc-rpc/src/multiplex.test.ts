import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  CoreRpcSession,
  CoreSessionError,
  encodeFrame,
  FRAME_KIND,
  isCoreFramedModeUnsupported,
  observeCore,
  openActiveCore,
  type CoreObserveEvent,
} from "./index.ts";

/** Keep consuming an active channel's screen output (CREDIT is returned as frames are pulled) and expose its closure. */
async function drained(opened: ReturnType<typeof openActiveCore>) {
  const stream = await opened;
  const closed = (async () => {
    for await (const _ of stream.events) {
      // Screen output is irrelevant here; consuming it returns CREDIT.
    }
  })().catch(() => undefined);
  return { ...stream, closed };
}

let root: string;
const servers: Server[] = [];
const serverSockets = new Set<Socket>();

interface FramedRpcRequest {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

beforeEach(() => {
  root = mkdtempSync("/tmp/sigo-hc-mux-");
});

afterEach(async () => {
  for (const socket of serverSockets) socket.destroy();
  serverSockets.clear();
  await Promise.all(
    servers.splice(0).map(async (srv) => {
      const closed = once(srv, "close");
      srv.close();
      await closed;
    }),
  );
  rmSync(root, { recursive: true, force: true });
});

describe("CoreRpcSession multiplexed terminal.attach channels", () => {
  test("multiplexes dozens of concurrent observe and active channels on 1 stream socket alongside 1 control socket, isolates close/takeover/in-flight abort, avoids control HOL blocking under flood, and notifies all streams on disconnect", async () => {
    const socketPath = join(root, "mux-core.sock");
    let acceptedConnections = 0;
    const liveConnections = new Set<Socket>();
    const channelToAddress = new Map<string, string>();
    const channelObserve = new Map<string, boolean>();
    const closedByClient: number[] = [];
    const receivedInputs = new Map<string, string>();
    const creditsByChannel = new Map<number, number>();
    let holdAttachFor: string | undefined;
    let releaseHeldAttach: (() => void) | undefined;
    let notifyAttachHeld: (() => void) | undefined;
    let streamServerSocket: Socket | undefined;

    const server = createServer((socket) => {
      acceptedConnections += 1;
      const connId = acceptedConnections;
      serverSockets.add(socket);
      liveConnections.add(socket);
      socket.on("error", () => socket.destroy());
      socket.once("close", () => {
        serverSockets.delete(socket);
        liveConnections.delete(socket);
      });

      let framed = false;
      let nextChannel = 1;
      let buf: Buffer = Buffer.alloc(0);

      const sendRpcReply = (id: number, result: unknown) => {
        if (socket.destroyed) return;
        const json = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, result }));
        socket.write(encodeFrame(0, FRAME_KIND.DATA, json));
      };

      socket.on("data", (chunk: Buffer) => {
        buf = buf.length > 0 ? Buffer.concat([buf, chunk]) : chunk;
        while (buf.length > 0) {
          if (!framed) {
            const nl = buf.indexOf(10);
            if (nl < 0) return;
            const line = buf.subarray(0, nl);
            buf = buf.subarray(nl + 1);
            const req = JSON.parse(line.toString()) as FramedRpcRequest;
            if (req.method === "hello") {
              socket.write(
                `${JSON.stringify({
                  jsonrpc: "2.0",
                  id: req.id,
                  result: { generation: 1, framed: true, core: { id: "core-mux-1", name: "mac" } },
                })}\n`,
              );
              framed = true;
            }
            continue;
          }

          if (buf.length < 9) return;
          const channel = buf.readUInt32LE(0);
          const kind = buf.readUInt8(4);
          const length = buf.readUInt32LE(5);
          if (buf.length < 9 + length) return;
          const payload = buf.subarray(9, 9 + length);
          buf = buf.subarray(9 + length);

          const key = `${connId}:${channel}`;
          if (channel > 0) {
            if (kind === FRAME_KIND.CLOSE) {
              closedByClient.push(channel);
              channelToAddress.delete(key);
              channelObserve.delete(key);
              if (!socket.destroyed) {
                socket.write(encodeFrame(channel, FRAME_KIND.CLOSE, Buffer.alloc(0)));
              }
            } else if (kind === FRAME_KIND.CREDIT) {
              const grant = payload.readUInt32LE(0);
              creditsByChannel.set(channel, (creditsByChannel.get(channel) ?? 0) + grant);
            } else if (kind === FRAME_KIND.DATA) {
              const addr = channelToAddress.get(key) ?? "unknown";
              receivedInputs.set(addr, (receivedInputs.get(addr) ?? "") + payload.toString());
            }
            continue;
          }

          if (kind !== FRAME_KIND.DATA) continue;
          const req = JSON.parse(payload.toString()) as FramedRpcRequest;

          if (req.method === "events.subscribe") {
            const ch = nextChannel++;
            sendRpcReply(req.id, { channel: ch, seq: 1, terminals: [] });
            continue;
          }

          if (req.method === "terminal.get") {
            sendRpcReply(req.id, {
              address: req.params["terminal"],
              state: "live",
              cols: 80,
              rows: 24,
            });
            continue;
          }

          if (req.method === "terminal.attach") {
            streamServerSocket = socket;
            const addr = String(req.params["terminal"]);
            const observe = req.params["observe"] === true;
            const cols = Number(req.params["cols"] ?? 80);
            const rows = Number(req.params["rows"] ?? 24);

            const completeAttach = () => {
              if (socket.destroyed) return;
              const ch = nextChannel++;
              channelToAddress.set(`${connId}:${ch}`, addr);
              channelObserve.set(`${connId}:${ch}`, observe);
              const replyJson = Buffer.from(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: req.id,
                  result: {
                    channel: ch,
                    resize_notifications: observe,
                    automatic_input: true,
                    terminal: {
                      address: addr,
                      pid: 1000 + ch,
                      created_ms: 5000,
                      cols,
                      rows,
                    },
                  },
                }),
              );
              const grid = Buffer.alloc(4);
              grid.writeUInt16LE(cols, 0);
              grid.writeUInt16LE(rows, 2);
              // Coalesce channel-0 RPC result + channel-N initial RESIZE/DATA into a single write chunk
              // matching real herdr-core wire behavior.
              const frames = [encodeFrame(0, FRAME_KIND.DATA, replyJson)];
              if (observe) frames.push(encodeFrame(ch, FRAME_KIND.RESIZE, grid));
              frames.push(encodeFrame(ch, FRAME_KIND.DATA, Buffer.from(`init:${addr}`)));
              socket.write(Buffer.concat(frames));
            };

            if (holdAttachFor === addr) {
              holdAttachFor = undefined;
              releaseHeldAttach = completeAttach;
              notifyAttachHeld?.();
              notifyAttachHeld = undefined;
              continue;
            }
            completeAttach();
            continue;
          }

          sendRpcReply(req.id, {});
        }
      });
    });

    server.listen(socketPath);
    await once(server, "listening");
    servers.push(server);

    const controlSession = await CoreRpcSession.connect(socketPath, {
      expectedCoreId: "core-mux-1",
      requireFramed: true,
    });
    const streamSession = await CoreRpcSession.connect(socketPath, {
      expectedCoreId: "core-mux-1",
      requireFramed: true,
    });

    try {
      const sub = await controlSession.subscribeEvents();
      expect(sub.state).toBe("open");
      expect(acceptedConnections).toBe(2);
      expect(liveConnections.size).toBe(2);

      // 1. Open 32 concurrent observe streams + 32 concurrent active/presize streams over streamSession.
      const PANE_COUNT = 32;
      const observeControllers: AbortController[] = [];
      const activeControllers: AbortController[] = [];
      const observedEvents = new Map<string, CoreObserveEvent[]>();
      const observeErrors = new Map<string, unknown>();
      const observeTasks: Promise<void>[] = [];

      for (let i = 0; i < PANE_COUNT; i += 1) {
        const addr = `t${i}`;
        const obsCtrl = new AbortController();
        observeControllers.push(obsCtrl);
        observedEvents.set(addr, []);
        observeTasks.push(
          (async () => {
            try {
              for await (const evt of observeCore(socketPath, "core-mux-1", addr, obsCtrl.signal, {
                session: controlSession,
                streamSession,
              })) {
                observedEvents.get(addr)?.push(evt);
              }
            } catch (error) {
              observeErrors.set(addr, error);
            }
          })(),
        );
      }

      const activeHandles = await Promise.all(
        Array.from({ length: PANE_COUNT }, (_, i) => {
          const actCtrl = new AbortController();
          activeControllers.push(actCtrl);
          return drained(
            openActiveCore(
              socketPath,
              "core-mux-1",
              `t${i}`,
              { cols: 100 + i, rows: 30 },
              actCtrl.signal,
              { streamSession },
            ),
          );
        }),
      );

      await expect
        .poll(() =>
          Array.from(
            { length: PANE_COUNT },
            (_, i) => observedEvents.get(`t${i}`)?.length ?? 0,
          ).every((count) => count >= 2),
        )
        .toBe(true);

      // Still strictly 2 Unix sockets total (1 control/events + 1 multiplexed stream session)!
      expect(acceptedConnections).toBe(2);
      expect(liveConnections.size).toBe(2);

      // 2. Closing a single observe stream and preempting/replacing a single active stream only closes those channels.
      observeControllers[0]!.abort();
      activeControllers[0]!.abort();
      await activeHandles[0]!.closed;
      await expect.poll(() => closedByClient.length).toBe(2);

      // Re-take active control on t0 and verify sibling t5 still sends input independently.
      const retakeCtrl = new AbortController();
      activeControllers[0] = retakeCtrl;
      const retaken = await drained(
        openActiveCore(socketPath, "core-mux-1", "t0", { cols: 120, rows: 40 }, retakeCtrl.signal, {
          streamSession,
        }),
      );
      activeHandles[0] = retaken;
      expect(retaken.send({ kind: "data", data: Buffer.from("hello-t0") })).toBe(true);
      expect(activeHandles[5]!.send({ kind: "data", data: Buffer.from("hello-t5") })).toBe(true);
      await expect.poll(() => receivedInputs.get("t0")).toBe("hello-t0");
      await expect.poll(() => receivedInputs.get("t5")).toBe("hello-t5");
      expect(acceptedConnections).toBe(2);

      // 3. Aborting an in-flight attach before server reply retires the late channel cleanly without breaking streamSession.
      holdAttachFor = "t-orphan";
      const heldPromise = new Promise<void>((resolve) => {
        notifyAttachHeld = resolve;
      });
      const orphanCtrl = new AbortController();
      const orphanTask = (async () => {
        for await (const _ of observeCore(socketPath, "core-mux-1", "t-orphan", orphanCtrl.signal, {
          streamSession,
        })) {
          // Aborted before reply.
        }
      })().catch(() => undefined);
      await heldPromise;
      orphanCtrl.abort();
      await orphanTask;
      const closedBeforeOrphan = closedByClient.length;
      releaseHeldAttach?.();
      await expect.poll(() => closedByClient.length).toBe(closedBeforeOrphan + 1);
      expect(streamSession.state).toBe("open");

      // 4. High-volume output flood on t1's observe channel (channel 2) does not block control RPCs on controlSession.
      const FLOOD_CHUNKS = 256;
      const CHUNK_SIZE = 16 * 1024;
      const floodChannel = 2; // t1 observe channel (t0 was channel 1)
      const floodPayload = Buffer.alloc(CHUNK_SIZE, 0x41);
      const floodBurst = Buffer.concat(
        Array.from({ length: FLOOD_CHUNKS }, () =>
          encodeFrame(floodChannel, FRAME_KIND.DATA, floodPayload),
        ),
      );
      streamServerSocket!.write(floodBurst);

      const rpcStart = performance.now();
      const controlReplies = await Promise.all(
        Array.from({ length: 10 }, (_, idx) =>
          controlSession.call("terminal.get", { terminal: `t${idx}` }),
        ),
      );
      const rpcElapsedMs = performance.now() - rpcStart;
      expect(controlReplies).toHaveLength(10);
      expect(rpcElapsedMs).toBeLessThan(500);

      await expect
        .poll(() => creditsByChannel.get(floodChannel) ?? 0)
        .toBeGreaterThanOrEqual(FLOOD_CHUNKS * CHUNK_SIZE);

      // 5. Full stream-socket disconnect notifies all remaining active observe & active streams while controlSession stays open.
      streamServerSocket!.destroy();
      await Promise.all([...observeTasks, ...activeHandles.map((h) => h.closed)]);
      expect(controlSession.state).toBe("open");
      // t1..t31 were still active when the stream socket dropped, so each received CoreSessionError("stream", "closed").
      expect(observeErrors.get("t1")).toBeInstanceOf(CoreSessionError);
      expect(observeErrors.get("t31")).toBeInstanceOf(CoreSessionError);
    } finally {
      controlSession.close();
      streamSession.close();
    }
  });

  test("distinguishes framed_unsupported handshake rejection with a typed error code instead of message matching", async () => {
    const socketPath = join(root, "legacy-plain.sock");
    const server = createServer((socket) => {
      serverSockets.add(socket);
      socket.once("close", () => serverSockets.delete(socket));
      let buf: Buffer = Buffer.alloc(0);
      socket.on("data", (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        const nl = buf.indexOf(10);
        if (nl < 0) return;
        const req = JSON.parse(buf.subarray(0, nl).toString()) as FramedRpcRequest;
        socket.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: req.id,
            result: { generation: 1, framed: false, core: { id: "legacy-1", name: "legacy" } },
          })}\n`,
        );
      });
    });
    server.listen(socketPath);
    await once(server, "listening");
    servers.push(server);

    let caught: unknown;
    try {
      await CoreRpcSession.connect(socketPath, {
        expectedCoreId: "legacy-1",
        requireFramed: true,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CoreSessionError);
    expect(isCoreFramedModeUnsupported(caught)).toBe(true);
    expect((caught as CoreSessionError).code).toBe("framed_unsupported");
    expect(isCoreFramedModeUnsupported(new CoreSessionError("handshake", "handshake_failed"))).toBe(
      false,
    );
  });

  test("keeps interactive sibling echo latency in single-digit milliseconds and paces discarded active-channel credit under a 50 MiB/s multiplexed flood", async () => {
    const socketPath = join(root, "hol-flood.sock");
    const INITIAL_CREDIT = 256 * 1024;
    const CHUNK_BYTES = 16 * 1024;
    const channelCredit = new Map<number, number>();
    const channelAddr = new Map<number, string>();
    const channelIsObserve = new Map<number, boolean>();
    const totalSentByChannel = new Map<number, number>();
    let serverSocket: Socket | undefined;

    const server = createServer((socket) => {
      serverSockets.add(socket);
      serverSocket = socket;
      socket.on("error", () => socket.destroy());
      socket.once("close", () => serverSockets.delete(socket));

      let framed = false;
      let nextCh = 1;
      let buf: Buffer = Buffer.alloc(0);

      socket.on("data", (chunk: Buffer) => {
        buf = buf.length > 0 ? Buffer.concat([buf, chunk]) : chunk;
        while (buf.length > 0) {
          if (!framed) {
            const nl = buf.indexOf(10);
            if (nl < 0) return;
            const req = JSON.parse(buf.subarray(0, nl).toString()) as FramedRpcRequest;
            buf = buf.subarray(nl + 1);
            socket.write(
              `${JSON.stringify({
                jsonrpc: "2.0",
                id: req.id,
                result: { generation: 1, framed: true, core: { id: "core-hol", name: "mac" } },
              })}\n`,
            );
            framed = true;
            continue;
          }
          if (buf.length < 9) return;
          const ch = buf.readUInt32LE(0);
          const kind = buf.readUInt8(4);
          const len = buf.readUInt32LE(5);
          if (buf.length < 9 + len) return;
          const payload = buf.subarray(9, 9 + len);
          buf = buf.subarray(9 + len);

          if (ch > 0) {
            if (kind === FRAME_KIND.CREDIT) {
              const add = payload.readUInt32LE(0);
              channelCredit.set(ch, (channelCredit.get(ch) ?? 0) + add);
            } else if (kind === FRAME_KIND.CLOSE) {
              channelCredit.delete(ch);
              channelAddr.delete(ch);
              channelIsObserve.delete(ch);
              if (!socket.destroyed) {
                socket.write(encodeFrame(ch, FRAME_KIND.CLOSE, Buffer.alloc(0)));
              }
            } else if (kind === FRAME_KIND.DATA) {
              const addr = channelAddr.get(ch);
              // Immediately echo interactive input to all attached channels of `echo`.
              if (addr === "echo" && !socket.destroyed) {
                for (const [targetCh, targetAddr] of channelAddr) {
                  if (targetAddr === "echo") {
                    socket.write(encodeFrame(targetCh, FRAME_KIND.DATA, Buffer.from(payload)));
                  }
                }
              }
            }
            continue;
          }

          if (kind !== FRAME_KIND.DATA) continue;
          const req = JSON.parse(payload.toString()) as FramedRpcRequest;
          if (req.method === "terminal.attach") {
            const addr = String(req.params["terminal"]);
            const obs = req.params["observe"] === true;
            const ch = nextCh++;
            channelAddr.set(ch, addr);
            channelIsObserve.set(ch, obs);
            channelCredit.set(ch, INITIAL_CREDIT);
            totalSentByChannel.set(ch, 0);

            const replyJson = Buffer.from(
              JSON.stringify({
                jsonrpc: "2.0",
                id: req.id,
                result: {
                  channel: ch,
                  resize_notifications: obs,
                  automatic_input: true,
                  terminal: {
                    address: addr,
                    pid: 2000 + ch,
                    created_ms: 1000,
                    cols: 100,
                    rows: 30,
                  },
                },
              }),
            );
            const grid = Buffer.alloc(4);
            grid.writeUInt16LE(100, 0);
            grid.writeUInt16LE(30, 2);
            const frames = [encodeFrame(0, FRAME_KIND.DATA, replyJson)];
            if (obs) frames.push(encodeFrame(ch, FRAME_KIND.RESIZE, grid));
            frames.push(encodeFrame(ch, FRAME_KIND.DATA, Buffer.from(`ready:${addr}`)));
            socket.write(Buffer.concat(frames));
          }
        }
      });
    });

    server.listen(socketPath);
    await once(server, "listening");
    servers.push(server);

    const streamSession = await CoreRpcSession.connect(socketPath, {
      expectedCoreId: "core-hol",
      requireFramed: true,
    });
    const floodCtrl = new AbortController();
    const echoCtrl = new AbortController();

    // Consumer for `flood` observe simulates competing 4 ms downstream pacing (~16 MiB/s), while `echo` drains immediately.
    let floodObservedBytes = 0;
    const floodObserveTask = (async () => {
      for await (const ev of observeCore(socketPath, "core-hol", "flood", floodCtrl.signal, {
        streamSession,
      })) {
        if (ev.kind === "data") {
          floodObservedBytes += ev.data.byteLength;
          if (floodObservedBytes % (64 * 1024) === 0) {
            await new Promise((resolve) => setTimeout(resolve, 4));
          }
        }
      }
    })().catch(() => undefined);

    const pendingEchoes = new Map<string, (at: number) => void>();
    let echoReady = false;
    const echoObserveTask = (async () => {
      for await (const ev of observeCore(socketPath, "core-hol", "echo", echoCtrl.signal, {
        streamSession,
      })) {
        if (ev.kind === "data") {
          const text = Buffer.from(ev.data).toString("utf8");
          if (text.includes("ready:echo")) echoReady = true;
          for (const [token, resolve] of pendingEchoes) {
            if (text.includes(token)) {
              pendingEchoes.delete(token);
              resolve(performance.now());
            }
          }
        }
      }
    })().catch(() => undefined);

    const floodActive = await drained(
      openActiveCore(socketPath, "core-hol", "flood", { cols: 100, rows: 30 }, floodCtrl.signal, {
        streamSession,
      }),
    );
    const echoActive = await drained(
      openActiveCore(socketPath, "core-hol", "echo", { cols: 100, rows: 30 }, echoCtrl.signal, {
        streamSession,
      }),
    );
    await expect.poll(() => echoReady).toBe(true);

    // Pump 50 MiB/s (64 KiB every 1.25 ms = 256 KiB every 5 ms) across all `flood` channels respecting per-channel credit windows.
    const floodChunk = Buffer.alloc(CHUNK_BYTES, 0x58);
    const pumpTimer = setInterval(() => {
      if (!serverSocket || serverSocket.destroyed) return;
      for (const [ch, addr] of channelAddr) {
        if (addr !== "flood") continue;
        let budget = Math.min(channelCredit.get(ch) ?? 0, 256 * 1024);
        let sentThisTick = 0;
        while (budget >= CHUNK_BYTES && sentThisTick < 256 * 1024) {
          serverSocket.write(encodeFrame(ch, FRAME_KIND.DATA, floodChunk));
          budget -= CHUNK_BYTES;
          sentThisTick += CHUNK_BYTES;
          channelCredit.set(ch, budget);
          totalSentByChannel.set(ch, (totalSentByChannel.get(ch) ?? 0) + CHUNK_BYTES);
        }
      }
    }, 5);

    try {
      await new Promise((resolve) => setTimeout(resolve, 40));
      const rtts: number[] = [];
      for (let i = 0; i < 16; i += 1) {
        const token = `PING_${i}_END`;
        const started = performance.now();
        const echoed = new Promise<number>((resolve) => pendingEchoes.set(token, resolve));
        expect(echoActive.send({ kind: "data", data: Buffer.from(token) })).toBe(true);
        const finished = await echoed;
        rtts.push(finished - started);
        await new Promise((resolve) => setTimeout(resolve, 12));
      }
      rtts.sort((a, b) => a - b);
      const p50 = rtts[Math.floor(rtts.length * 0.5)]!;
      const p95 = rtts[Math.floor(rtts.length * 0.95)]!;
      expect(p50).toBeLessThan(8);
      expect(p95).toBeLessThan(20);

      // The active `flood` channel forwards its screen bytes (no discard pacing, ADR-0049 decision 8); consuming them returns CREDIT.
      const floodActiveCh = [...channelAddr.entries()].find(
        ([ch, addr]) => addr === "flood" && channelIsObserve.get(ch) === false,
      )?.[0];
      expect(floodActiveCh).toBeDefined();
      expect(totalSentByChannel.get(floodActiveCh!) ?? 0).toBeGreaterThan(0);
    } finally {
      clearInterval(pumpTimer);
      floodCtrl.abort();
      echoCtrl.abort();
      await Promise.all([floodObserveTask, echoObserveTask, floodActive.closed, echoActive.closed]);
      streamSession.close();
    }
  });
});
