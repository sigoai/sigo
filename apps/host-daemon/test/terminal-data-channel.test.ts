import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CoreSessions } from "@sigo/environment/server";
import { encodeFrame, FRAME_KIND } from "@sigo/hc-rpc";
import { TerminalControl } from "@sigo/terminals/server";
import { afterEach, expect, test } from "vitest";

import { TerminalDataChannels } from "../src/terminal-data-channel.ts";
import {
  roots,
  fakeCore,
  peer,
  ownerAccess,
  send,
  reference,
  ENVIRONMENT,
  DIAGNOSTIC_WRITE_TIME,
} from "./terminal-data-channel-fixture.ts";

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, {
      recursive: true,
      force: true,
    });
});

test.each([false, true])(
  "only opted-in local human input gets a core write timestamp (Relay: %s)",
  async (relay) => {
    const { channels, written } = fakeCore({
      t1: [],
    });
    const client = peer();
    const access = ownerAccess();
    const channel = channels.open(
      {
        ...access,
        relay,
      },
      client.transport,
    );
    try {
      send(channel, {
        kind: "mount",
        mountId: 1,
        visible: true,
        reference: reference("t1"),
      });
      await expect
        .poll(() => client.records.some((record) => record.kind === "control"))
        .toBe(true);
      send(channel, {
        kind: "take",
        mountId: 1,
        takeId: 1,
        cols: 80,
        rows: 24,
      });
      const taken = () =>
        client.records.find((record) => record.kind === "control" && record.takeId === 1);
      await expect.poll(taken).toMatchObject({
        owner: "self",
        take: "taken",
      });
      const control = taken();
      if (control?.kind !== "control") throw new Error("Missing takeover receipt.");
      const { epoch } = control;
      send(
        channel,
        {
          kind: "input",
          mountId: 1,
          epoch,
          seq: 1,
          data: Uint8Array.of(0x61),
        },
        {
          kind: "input",
          mountId: 1,
          epoch,
          seq: 2,
          data: Uint8Array.of(0x62),
          trace: true,
        },
        {
          kind: "reply",
          mountId: 1,
          epoch,
          seq: 3,
          data: new TextEncoder().encode("\x1b_Gi=1;OK\x1b\\"),
        },
      );
      await expect
        .poll(() => client.records.filter((record) => record.kind === "input_receipt"))
        .toEqual([
          {
            kind: "input_receipt",
            mountId: 1,
            seq: 1,
            result: "accepted",
          },
          {
            kind: "input_receipt",
            mountId: 1,
            seq: 2,
            result: "accepted",
            ...(!relay && {
              writtenAt: DIAGNOSTIC_WRITE_TIME,
            }),
          },
          {
            kind: "input_receipt",
            mountId: 1,
            seq: 3,
            result: "accepted",
          },
        ]);
      expect(written.map(({ command }) => command)).toEqual([
        "resize 80x24",
        "data 61",
        "data 62",
        "automatic 1b5f47693d313b4f4b1b5c",
      ]);
    } finally {
      access.end();
    }
  },
);
test("skips background presize attach and terminal.get RPC when terminal is already finished in catalog", async () => {
  const root = mkdtempSync(join(tmpdir(), "sigo-presize-finished-"));
  roots.push(root);
  const socketPath = join(root, "core.sock");
  let activeAttaches = 0;
  let terminalGetCalls = 0;
  let eventSocket: import("node:net").Socket | undefined;
  let eventChannel = 0;
  const openSockets = new Set<import("node:net").Socket>();
  const server = createServer((socket) => {
    openSockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => openSockets.delete(socket));
    let framed = false;
    let nextCh = 1;
    let buf: Buffer = Buffer.alloc(0);
    const reply = (id: number, result: unknown) => {
      if (socket.destroyed) return;
      socket.write(
        encodeFrame(
          0,
          FRAME_KIND.DATA,
          Buffer.from(
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              result,
            }),
          ),
        ),
      );
    };
    socket.on("data", (chunk: Buffer) => {
      buf = buf.length > 0 ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length > 0) {
        if (!framed) {
          const nl = buf.indexOf(10);
          if (nl < 0) return;
          const req = JSON.parse(buf.subarray(0, nl).toString()) as {
            id: number;
            method: string;
          };
          buf = buf.subarray(nl + 1);
          if (req.method === "hello") {
            socket.write(
              `${JSON.stringify({
                jsonrpc: "2.0",
                id: req.id,
                result: {
                  generation: 1,
                  framed: true,
                  core: {
                    id: "core-1",
                    name: "mac",
                  },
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
          if (kind === FRAME_KIND.CLOSE && !socket.destroyed) {
            socket.write(encodeFrame(ch, FRAME_KIND.CLOSE, Buffer.alloc(0)));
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
          eventSocket = socket;
          eventChannel = nextCh++;
          reply(req.id, {
            channel: eventChannel,
            seq: 1,
            terminals: [
              {
                address: "t1",
                name: "job",
                state: "live",
                cols: 80,
                rows: 24,
              },
            ],
          });
          continue;
        }
        if (req.method === "terminal.list") {
          reply(req.id, {
            terminals: [
              {
                address: "t1",
                name: "job",
                state: "live",
                cols: 80,
                rows: 24,
              },
            ],
            machines: [],
          });
          continue;
        }
        if (req.method === "terminal.get") {
          terminalGetCalls += 1;
          reply(req.id, {
            address: "t1",
            name: "job",
            state: "finished",
            exit_code: 0,
          });
          continue;
        }
        if (req.method === "terminal.attach") {
          const observe = req.params?.["observe"] === true;
          if (!observe) activeAttaches += 1;
          const attachCh = nextCh++;
          reply(req.id, {
            channel: attachCh,
            resize_notifications: observe,
            automatic_input: true,
            terminal: {
              address: "t1",
              pid: 500,
              created_ms: 1000,
              cols: 80,
              rows: 24,
            },
          });
          const grid = Buffer.alloc(4);
          grid.writeUInt16LE(80, 0);
          grid.writeUInt16LE(24, 2);
          if (observe) socket.write(encodeFrame(attachCh, FRAME_KIND.RESIZE, grid));
          socket.write(encodeFrame(attachCh, FRAME_KIND.DATA, Buffer.from("done\r\n")));
          continue;
        }
        reply(req.id, {});
      }
    });
  });
  server.listen(socketPath);
  await once(server, "listening");
  const coreSessions = new CoreSessions([socketPath], {
    persistent: true,
    environmentId: ENVIRONMENT,
  });
  const terminalControl = new TerminalControl(coreSessions, ENVIRONMENT);
  const channels = new TerminalDataChannels({
    terminalControl,
  });
  const client = peer();
  const access = ownerAccess();
  const channel = channels.open(access, client.transport);
  try {
    send(channel, {
      kind: "mount",
      mountId: 1,
      visible: false,
      reference: reference("t1"),
    });
    await expect.poll(() => client.records.some((record) => record.kind === "control")).toBe(true);

    // Transition t1 to `finished` in the catalog before background presize arrives.
    eventSocket!.write(
      encodeFrame(
        eventChannel,
        FRAME_KIND.DATA,
        Buffer.from(
          `${JSON.stringify({
            jsonrpc: "2.0",
            method: "event",
            params: {
              seq: 2,
              type: "finished",
              terminal: "t1",
              data: {
                exit_code: 0,
                finished_ms: 9999,
              },
            },
          })}\n`,
        ),
      ),
    );
    await expect
      .poll(() => coreSessions.projection?.findCandidate("core-1", "t1")?.state)
      .toBe("finished");
    const getCallsBeforePresize = terminalGetCalls;
    send(channel, {
      kind: "take",
      mountId: 1,
      takeId: 7,
      cols: 100,
      rows: 30,
    });
    await expect
      .poll(() => client.records.find((r) => r.kind === "control" && r.takeId === 7))
      .toMatchObject({
        kind: "control",
        mountId: 1,
        takeId: 7,
        take: "unavailable",
        owner: "none",
      });
    expect(activeAttaches).toBe(0);
    expect(terminalGetCalls).toBe(getCallsBeforePresize);
  } finally {
    access.end();
    coreSessions.close();
    for (const s of openSockets) s.destroy();
    const closed = once(server, "close");
    server.close();
    await closed;
  }
});
