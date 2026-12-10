import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

import { CoreSessionError, encodeFrame, FRAME_KIND, type CoreObserveEvent } from "@sigo/hc-rpc";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { CoreSessions } from "./core-sessions.ts";

let root: string;
let server: Server | undefined;
const serverSockets = new Set<Socket>();

beforeEach(() => {
  root = mkdtempSync("/tmp/sigo-core-sessions-mux-");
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

describe("CoreSessions persistent 2-socket local core multiplexing", () => {
  test("maintains exactly 2 Unix sockets (1 control/events + 1 multiplexed terminal data stream) across dozens of local and machine observe + openActive streams and recovers when the data socket drops", async () => {
    const socketPath = join(root, "core.sock");
    const LOCAL_COUNT = 24;
    const MACHINE_COUNT = 4;

    const localTerminals = Array.from({ length: LOCAL_COUNT }, (_, i) => ({
      address: `t${i}`,
      name: `local-${i}`,
      state: "live" as const,
      cols: 80,
      rows: 24,
    }));
    const machineTerminals = Array.from({ length: MACHINE_COUNT }, (_, i) => ({
      address: `alpha/t${i}`,
      name: `remote-${i}`,
      state: "live" as const,
      cols: 80,
      rows: 24,
    }));
    const machines = [
      {
        id: "machine-alpha",
        name: "alpha",
        state: "connected",
        since_ms: null,
        why: null,
        host: "alpha.local",
        version: "0.1.23",
      },
    ];

    let acceptedConnections = 0;
    const liveSockets = new Set<Socket>();
    let controlSocket: Socket | undefined;
    let streamSocket: Socket | undefined;
    const inputs = new Map<string, string>();
    const channelAddresses = new Map<Socket, Map<number, string>>();

    server = createServer((socket) => {
      acceptedConnections += 1;
      serverSockets.add(socket);
      liveSockets.add(socket);
      const perSocketChannels = new Map<number, string>();
      channelAddresses.set(socket, perSocketChannels);
      socket.on("error", () => socket.destroy());
      socket.once("close", () => {
        serverSockets.delete(socket);
        liveSockets.delete(socket);
        channelAddresses.delete(socket);
      });

      let framed = false;
      let nextChannel = 1;
      let buf: Buffer = Buffer.alloc(0);

      const reply = (id: number, result: unknown) => {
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
            const req = JSON.parse(line.toString()) as { id: number; method: string };
            if (req.method === "hello") {
              socket.write(
                `${JSON.stringify({
                  jsonrpc: "2.0",
                  id: req.id,
                  result: {
                    generation: 1,
                    framed: true,
                    core: { id: "core-local-1", name: "mac" },
                  },
                })}\n`,
              );
              framed = true;
            }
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
            if (kind === FRAME_KIND.CLOSE) {
              perSocketChannels.delete(ch);
              if (!socket.destroyed) {
                socket.write(encodeFrame(ch, FRAME_KIND.CLOSE, Buffer.alloc(0)));
              }
            } else if (kind === FRAME_KIND.DATA) {
              const addr = perSocketChannels.get(ch) ?? "unknown";
              inputs.set(addr, (inputs.get(addr) ?? "") + payload.toString());
            }
            continue;
          }

          if (kind !== FRAME_KIND.DATA) continue;
          const req = JSON.parse(payload.toString()) as {
            id: number;
            method: string;
            params?: Record<string, unknown>;
          };

          if (req.method === "events.subscribe") {
            controlSocket = socket;
            const eventCh = nextChannel++;
            reply(req.id, {
              channel: eventCh,
              seq: 1,
              terminals: [...localTerminals, ...machineTerminals],
            });
            continue;
          }
          if (req.method === "terminal.list") {
            reply(req.id, {
              terminals: [...localTerminals, ...machineTerminals],
              machines,
            });
            continue;
          }
          if (req.method === "machine.list") {
            reply(req.id, { machines });
            continue;
          }
          if (req.method === "terminal.get") {
            const target = String(req.params?.["terminal"] ?? "");
            reply(req.id, { address: target, state: "live", cols: 80, rows: 24 });
            continue;
          }
          if (req.method === "terminal.attach") {
            streamSocket = socket;
            const target = String(req.params?.["terminal"] ?? "");
            const observe = req.params?.["observe"] === true;
            const remote = target.includes("/");
            const cols = Number(req.params?.["cols"] ?? 80);
            const rows = Number(req.params?.["rows"] ?? 24);
            const attachCh = nextChannel++;
            perSocketChannels.set(attachCh, target);
            const replyJson = Buffer.from(
              JSON.stringify({
                jsonrpc: "2.0",
                id: req.id,
                result: {
                  channel: attachCh,
                  resize_notifications: observe && !remote,
                  automatic_input: true,
                  terminal: {
                    address: target,
                    pid: 2000 + attachCh,
                    created_ms: 9000,
                    cols,
                    rows,
                  },
                },
              }),
            );
            const frames = [encodeFrame(0, FRAME_KIND.DATA, replyJson)];
            if (observe && !remote) {
              const grid = Buffer.alloc(4);
              grid.writeUInt16LE(cols, 0);
              grid.writeUInt16LE(rows, 2);
              frames.push(encodeFrame(attachCh, FRAME_KIND.RESIZE, grid));
            }
            frames.push(encodeFrame(attachCh, FRAME_KIND.DATA, Buffer.from(`screen:${target}`)));
            socket.write(Buffer.concat(frames));
            continue;
          }
          reply(req.id, {});
        }
      });
    });

    server.listen(socketPath);
    await once(server, "listening");

    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-mux-test",
    });

    try {
      const abort = new AbortController();
      await sessions.list(abort.signal);
      await expect
        .poll(async () => (await sessions.find("machine-alpha", abort.signal))?.coreId)
        .toBe("machine-alpha");

      const localCore = (await sessions.find("core-local-1", abort.signal))!;
      const alphaCore = (await sessions.find("machine-alpha", abort.signal))!;

      // Before any terminal streams attach, only 1 persistent control/events socket is open.
      expect(acceptedConnections).toBe(1);
      expect(liveSockets.size).toBe(1);

      const observeControllers: AbortController[] = [];
      const activeControllers: AbortController[] = [];
      const observed = new Map<string, CoreObserveEvent[]>();
      const observeErrors = new Map<string, unknown>();
      const observeRuns: Promise<void>[] = [];

      const startObserve = (core: typeof localCore, prefix: string, address: string) => {
        const key = `${prefix}${address}`;
        const ctrl = new AbortController();
        observeControllers.push(ctrl);
        observed.set(key, []);
        observeRuns.push(
          (async () => {
            try {
              for await (const evt of core.observe(address, ctrl.signal)) {
                observed.get(key)?.push(evt);
              }
            } catch (error) {
              observeErrors.set(key, error);
            }
          })(),
        );
      };

      for (let i = 0; i < LOCAL_COUNT; i += 1) startObserve(localCore, "", `t${i}`);
      for (let i = 0; i < MACHINE_COUNT; i += 1) startObserve(alphaCore, "alpha/", `t${i}`);

      // Keep consuming each active channel's screen output (CREDIT returns as frames are pulled) and expose its closure.
      const drained = async (opened: ReturnType<typeof localCore.openActive>) => {
        const stream = await opened;
        const closed = (async () => {
          for await (const _ of stream.events) {
            // Screen output is irrelevant here.
          }
        })().catch(() => undefined);
        return { ...stream, closed };
      };
      const activeHandles = await Promise.all([
        ...Array.from({ length: LOCAL_COUNT }, (_, i) => {
          const ctrl = new AbortController();
          activeControllers.push(ctrl);
          return drained(localCore.openActive(`t${i}`, { cols: 90, rows: 30 }, ctrl.signal));
        }),
        ...Array.from({ length: MACHINE_COUNT }, (_, i) => {
          const ctrl = new AbortController();
          activeControllers.push(ctrl);
          return drained(alphaCore.openActive(`t${i}`, { cols: 90, rows: 30 }, ctrl.signal));
        }),
      ]);

      await expect
        .poll(() => [...observed.values()].every((events) => events.length >= 2))
        .toBe(true);

      // Peak AND steady-state Unix sockets = strictly 2 (1 control + 1 multiplexed stream session)!
      expect(acceptedConnections).toBe(2);
      expect(liveSockets.size).toBe(2);
      expect(controlSocket).toBeDefined();
      expect(streamSocket).toBeDefined();
      expect(streamSocket).not.toBe(controlSocket);

      // Active input works on both local and machine-routed multiplexed channels.
      expect(activeHandles[0]!.send({ kind: "data", data: Buffer.from("local-key") })).toBe(true);
      expect(
        activeHandles[LOCAL_COUNT]!.send({ kind: "data", data: Buffer.from("remote-key") }),
      ).toBe(true);
      await expect.poll(() => inputs.get("t0")).toBe("local-key");
      await expect.poll(() => inputs.get("alpha/t0")).toBe("remote-key");

      // Closing one stream does not open new sockets or disrupt siblings.
      observeControllers[0]!.abort();
      activeControllers[0]!.abort();
      await activeHandles[0]!.closed;
      expect(liveSockets.size).toBe(2);

      // Dropping ONLY the data-stream socket notifies all active streams while control socket stays alive,
      // and a subsequent observe reconnects lazily back to 2 sockets.
      streamSocket!.destroy();
      await Promise.all([...observeRuns, ...activeHandles.map((h) => h.closed)]);
      await expect.poll(() => liveSockets.size).toBe(1);
      expect(acceptedConnections).toBe(2);
      expect(observeErrors.get("t1")).toBeInstanceOf(CoreSessionError);
      expect(observeErrors.get("alpha/t1")).toBeInstanceOf(CoreSessionError);

      const recoverCtrl = new AbortController();
      const recoveredEvents: CoreObserveEvent[] = [];
      const recoverRun = (async () => {
        for await (const evt of localCore.observe("t1", recoverCtrl.signal)) {
          recoveredEvents.push(evt);
          if (recoveredEvents.length >= 2) recoverCtrl.abort();
        }
      })();
      await recoverRun;
      expect(recoveredEvents).toHaveLength(2);
      expect(liveSockets.size).toBe(2);
    } finally {
      sessions.close();
    }

    await expect.poll(() => liveSockets.size).toBe(0);
  });
});
