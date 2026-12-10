import { describe, expect, it } from "vitest";

import { AttachLedger, summarizeAttach } from "./attach-ledger.ts";

/** Hand-built hc frame: channel u32le, kind u8, length u32le, payload. */
function frame(channel: number, kind: number, payload: string | Buffer = ""): Buffer {
  const data = typeof payload === "string" ? Buffer.from(payload) : payload;
  const header = Buffer.alloc(9);
  header.writeUInt32LE(channel, 0);
  header.writeUInt8(kind, 4);
  header.writeUInt32LE(data.length, 5);
  return Buffer.concat([header, data]);
}

const helloRequest =
  '{"jsonrpc":"2.0","id":1,"method":"hello","params":{"generation":1,"framed":true}}\n';
const helloReply =
  '{"jsonrpc":"2.0","id":1,"result":{"generation":1,"core":{"id":"c"},"framed":true}}\n';
const attach = (id: number, terminal: string, observe: boolean) =>
  frame(
    0,
    0,
    JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "terminal.attach",
      params: { terminal, cols: 80, rows: 24, observe },
    }),
  );
const attached = (id: number, channel: number, terminal: string) =>
  frame(
    0,
    0,
    JSON.stringify({ jsonrpc: "2.0", id, result: { channel, terminal: { address: terminal } } }),
  );

describe("AttachLedger", () => {
  it("counts an attach from its channel reply until either side closes it", () => {
    const ledger = new AttachLedger();
    ledger.feed("client", Buffer.from(helloRequest));
    ledger.feed("core", Buffer.from(helloReply));
    ledger.feed("client", Buffer.concat([attach(2, "t1", true), attach(3, "t2", false)]));
    // Reply and first output frames coalesced in one chunk, split mid-frame across two chunks.
    const burst = Buffer.concat([
      attached(2, 5, "t1"),
      frame(5, 0, "x".repeat(100)),
      attached(3, 6, "t2"),
    ]);
    ledger.feed("core", burst.subarray(0, 40));
    ledger.feed("core", burst.subarray(40));
    expect(summarizeAttach([ledger])).toEqual({
      channels: 2,
      observe: 1,
      active: 1,
      terminals: 2,
      duplicated: 0,
      opened: 2,
    });

    ledger.feed("client", frame(5, 2));
    ledger.feed("core", frame(6, 2));
    expect(summarizeAttach([ledger])).toMatchObject({ channels: 0, terminals: 0, opened: 2 });
  });

  it("flags a terminal served by two channels (Presize next to observe)", () => {
    const ledger = new AttachLedger();
    ledger.feed("client", Buffer.from(helloRequest));
    ledger.feed("core", Buffer.from(helloReply));
    ledger.feed("client", Buffer.concat([attach(2, "t1", true), attach(3, "t1", false)]));
    ledger.feed("core", Buffer.concat([attached(2, 4, "t1"), attached(3, 5, "t1")]));
    expect(summarizeAttach([ledger])).toMatchObject({ channels: 2, terminals: 1, duplicated: 1 });
  });

  it("ignores failed attaches and plain (unframed) connections", () => {
    const framed = new AttachLedger();
    framed.feed("client", Buffer.from(helloRequest));
    framed.feed("core", Buffer.from(helloReply));
    framed.feed("client", attach(2, "t9", true));
    framed.feed(
      "core",
      frame(0, 0, '{"jsonrpc":"2.0","id":2,"error":{"code":-1,"message":"gone"}}'),
    );

    const plain = new AttachLedger();
    plain.feed(
      "client",
      Buffer.from('{"jsonrpc":"2.0","id":1,"method":"hello","params":{"generation":1}}\n'),
    );
    plain.feed(
      "core",
      Buffer.from('{"jsonrpc":"2.0","id":1,"result":{"generation":1,"core":{"id":"c"}}}\n'),
    );
    plain.feed(
      "client",
      Buffer.from('{"jsonrpc":"2.0","id":2,"method":"terminal.list","params":{}}\n'),
    );

    expect(summarizeAttach([framed, plain])).toMatchObject({ channels: 0, opened: 0 });
  });
});
