import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { encodeFrame, FRAME_KIND, openActiveCore } from "./index.ts";

interface FramedRequest {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

let root: string;
const servers: Server[] = [];
const activeSockets = new Set<Socket>();

beforeEach(() => {
  root = mkdtempSync("/tmp/sigo-hc-rpc-viewer-");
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

describe("hc-rpc viewer streams", () => {
  test.each([
    [true, FRAME_KIND.AUTOMATIC_INPUT],
    [false, FRAME_KIND.DATA],
    [undefined, FRAME_KIND.DATA],
  ] as const)(
    "active stream sends query answers per automatic_input=%s and cell pixels and colors as FACTS (SIGO-353)",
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
      expect(active.send({ kind: "facts", display: { cell: [18, 36] } })).toBe(true);
      expect(active.send({ kind: "automatic", data: Buffer.from("\x1b_Gi=1;OK\x1b\\") })).toBe(
        true,
      );
      // Colors alone: core keeps the cell from the previous report and answers OSC 10/11/12 from these.
      const colors = { fg: "#ededef", bg: "#1d1d23", cursor: "#ededef" };
      expect(active.send({ kind: "facts", display: colors })).toBe(true);
      await expect.poll(() => frames.length).toBe(3);
      expect(frames[0]?.kind).toBe(FRAME_KIND.FACTS);
      expect(frames[0]?.payload.toString()).toBe('{"cell":[18,36]}');
      expect(frames[1]?.kind).toBe(answerKind);
      expect(frames[1]?.payload.toString()).toBe("\x1b_Gi=1;OK\x1b\\");
      expect(frames[2]?.kind).toBe(FRAME_KIND.FACTS);
      expect(frames[2]?.payload.toString()).toBe(
        '{"fg":"#ededef","bg":"#1d1d23","cursor":"#ededef"}',
      );
      abort.abort();
      expect((await active.events.next()).done).toBe(true);
    },
  );
});
