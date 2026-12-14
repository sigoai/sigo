import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";

import { encodeFrame, FRAME_KIND } from "@sigo/hc-rpc";
import { afterEach, beforeEach, vi } from "vitest";

export let root: string;
let server: Server | undefined;
const sockets = new Set<Socket>();

function sendFrame(socket: Socket, channel: number, kind: number, payload: Buffer): void {
  if (socket.destroyed) return;
  socket.write(encodeFrame(channel, kind, payload));
}

export interface FakeProjectionCore {
  setCoalesceFirstSubscribe(spec: {
    event: { type: string; terminal: string; data: unknown };
    closeAfter?: boolean;
  }): void;
  setHoldList(hold: boolean): void;
  waitListHeld(): Promise<void>;
  releaseHeldLists(): void;
  setSnapshotTerminals(next: FakeTerminal[]): void;
  setListTerminals(next: FakeTerminal[]): void;
  setListMachines(next: Record<string, unknown>[]): void;
  pushEvent(type: string, terminal: string, data: unknown): number;
  pushMissed(terminals: FakeTerminal[]): number;
  closeEventChannelOnly(): void;
  stats(): {
    framedConnections: number;
    subscribeCalls: number;
    listCalls: number;
    getCalls: number;
    activeEventChannel: number | undefined;
  };
}

export interface FakeTerminal {
  address: string;
  name: string | null;
  title?: string;
  state: "live" | "finished";
  cwd?: string;
  exit_code?: number | null;
  finished_ms?: number | null;
}

export async function startFakeProjectionCore(socketPath: string): Promise<FakeProjectionCore> {
  let framedConnections = 0;
  let subscribeCalls = 0;
  let listCalls = 0;
  let getCalls = 0;
  let nextChannel = 1;
  let seq = 10;
  let snapshotTerminals: FakeTerminal[] = [
    { address: "t1", name: "shell", title: "initial", state: "live" },
    { address: "t2", name: "temp", title: "to-delete", state: "live" },
  ];
  let listTerminals: FakeTerminal[] = [
    { address: "t1", name: "shell", title: "initial", state: "live" },
    { address: "t2", name: "temp", title: "to-delete", state: "live" },
    {
      address: "t3",
      name: "done-job",
      title: "job",
      state: "finished",
      exit_code: 137,
      finished_ms: 9_000,
    },
  ];
  let listMachines: Record<string, unknown>[] = [];
  const terminalMap = new Map<string, FakeTerminal>(listTerminals.map((t) => [t.address, t]));

  let activeSocket: Socket | undefined;
  let activeEventChannel: number | undefined;
  let holdList = false;
  const heldLists: { release: () => void }[] = [];
  let notifyListHeld: (() => void) | undefined;
  let coalesceFirstSubscribe:
    | { event: { type: string; terminal: string; data: unknown }; closeAfter?: boolean }
    | undefined;

  server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => sockets.delete(socket));
    let framed = false;
    let buf: Buffer = Buffer.alloc(0);

    const reply = (id: number, result: unknown) => {
      const json = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, result }));
      if (framed) sendFrame(socket, 0, FRAME_KIND.DATA, json);
      else socket.write(Buffer.concat([json, Buffer.from("\n")]));
    };

    const fail = (id: number, kind: string) => {
      const json = Buffer.from(
        JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, data: { kind } } }),
      );
      if (framed) sendFrame(socket, 0, FRAME_KIND.DATA, json);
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

        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test harness decodes JSON-RPC requests from the fake core socket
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
            core: { id: "core-proj-1", name: "mac" },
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
          const ch = nextChannel++;
          activeEventChannel = ch;
          if (coalesceFirstSubscribe && subscribeCalls === 1 && framed) {
            const spec = coalesceFirstSubscribe;
            coalesceFirstSubscribe = undefined;
            const replyJson = Buffer.from(
              JSON.stringify({
                jsonrpc: "2.0",
                id: req.id,
                result: {
                  channel: ch,
                  seq,
                  terminals: structuredClone(snapshotTerminals),
                },
              }),
            );
            seq += 1;
            const eventJson = Buffer.from(
              `${JSON.stringify({
                jsonrpc: "2.0",
                method: "event",
                params: {
                  seq,
                  type: spec.event.type,
                  terminal: spec.event.terminal,
                  data: spec.event.data,
                },
              })}\n`,
            );
            const frames = [
              encodeFrame(0, FRAME_KIND.DATA, replyJson),
              encodeFrame(ch, FRAME_KIND.DATA, eventJson),
            ];
            if (spec.closeAfter) {
              activeEventChannel = undefined;
              frames.push(encodeFrame(ch, FRAME_KIND.CLOSE, Buffer.alloc(0)));
            }
            if (!socket.destroyed) socket.write(Buffer.concat(frames));
            continue;
          }
          reply(req.id, {
            channel: ch,
            seq,
            terminals: structuredClone(snapshotTerminals),
          });
          continue;
        }

        if (req.method === "terminal.list") {
          listCalls += 1;
          const payloadObj = {
            terminals: structuredClone(listTerminals),
            machines: structuredClone(listMachines),
          };
          if (holdList) {
            heldLists.push({ release: () => reply(req.id, payloadObj) });
            notifyListHeld?.();
            notifyListHeld = undefined;
            continue;
          }
          reply(req.id, payloadObj);
          continue;
        }

        if (req.method === "terminal.get") {
          getCalls += 1;
          const terminalParam = req.params?.["terminal"];
          const addr = typeof terminalParam === "string" ? terminalParam : "";
          const found = terminalMap.get(addr);
          if (!found) fail(req.id, "not_found");
          else reply(req.id, { ...found });
          continue;
        }

        if (req.method === "terminal.send" || req.method === "terminal.keys") {
          const terminalParam = req.params?.["terminal"];
          const addr = typeof terminalParam === "string" ? terminalParam : "";
          const found = terminalMap.get(addr);
          if (!found) fail(req.id, "not_found");
          else if (found.state === "finished") fail(req.id, "finished");
          else reply(req.id, { ok: true });
          continue;
        }

        reply(req.id, {});
      }
    });
  });

  server.listen(socketPath);
  await once(server, "listening");

  return {
    setCoalesceFirstSubscribe(spec: {
      event: { type: string; terminal: string; data: unknown };
      closeAfter?: boolean;
    }) {
      coalesceFirstSubscribe = spec;
    },
    setHoldList(hold: boolean) {
      holdList = hold;
    },
    waitListHeld() {
      if (heldLists.length > 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        notifyListHeld = resolve;
      });
    },
    releaseHeldLists() {
      for (const item of heldLists.splice(0)) item.release();
    },
    setSnapshotTerminals(next: FakeTerminal[]) {
      snapshotTerminals = next;
    },
    setListTerminals(next: FakeTerminal[]) {
      listTerminals = next;
      terminalMap.clear();
      for (const t of next) terminalMap.set(t.address, t);
    },
    setListMachines(next: Record<string, unknown>[]) {
      listMachines = next;
    },
    pushEvent(type: string, terminal: string, data: unknown) {
      if (!activeSocket || activeEventChannel === undefined) {
        throw new Error("No active event channel");
      }
      seq += 1;
      sendFrame(
        activeSocket,
        activeEventChannel,
        FRAME_KIND.DATA,
        Buffer.from(
          `${JSON.stringify({
            jsonrpc: "2.0",
            method: "event",
            params: { seq, type, terminal, data },
          })}\n`,
        ),
      );
      return seq;
    },
    pushMissed(terminals: FakeTerminal[]) {
      if (!activeSocket || activeEventChannel === undefined) {
        throw new Error("No active event channel");
      }
      seq += 10;
      sendFrame(
        activeSocket,
        activeEventChannel,
        FRAME_KIND.DATA,
        Buffer.from(
          `${JSON.stringify({
            jsonrpc: "2.0",
            method: "missed",
            params: { seq, terminals },
          })}\n`,
        ),
      );
      return seq;
    },
    closeEventChannelOnly() {
      if (!activeSocket || activeEventChannel === undefined) {
        throw new Error("No active event channel");
      }
      const ch = activeEventChannel;
      activeEventChannel = undefined;
      sendFrame(activeSocket, ch, FRAME_KIND.CLOSE, Buffer.alloc(0));
    },
    stats() {
      return { framedConnections, subscribeCalls, listCalls, getCalls, activeEventChannel };
    },
  };
}

beforeEach(() => {
  root = mkdtempSync("/tmp/sigo-env-proj-");
});

afterEach(async () => {
  vi.useRealTimers();
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  if (server) {
    const closing = server;
    server = undefined;
    const closed = once(closing, "close");
    closing.close();
    await closed;
  }
  rmSync(root, { recursive: true, force: true });
});
