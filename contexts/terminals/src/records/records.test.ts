import { describe, expect, test } from "vitest";

import {
  decodeTerminalRecords,
  encodeTerminalRecord,
  encodeTerminalRecords,
  MAX_TERMINAL_INPUT_CHUNK_BYTES,
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
  MAX_TERMINAL_RECORD_BYTES,
  MAX_TERMINAL_REPLY_BYTES,
  TERMINAL_RECORDS_VERSION,
  TerminalRecordError,
  TerminalRecordReader,
  decodeDownstreamRecord,
  type DownstreamRecord,
  type UpstreamRecord,
} from "../contract.ts";

// Binary record contract (ADR-0028): each record = u32 LE length (byte count after it) + u8 type + fields (all integers little-endian).
// Expected wire bytes are hand-written from the docs format (hex literals) rather than derived via the encoder.

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
/** Strip readability whitespace. */
const wire = (value: string) => value.replace(/\s+/g, "");
const bytes = (value: string) => new Uint8Array(Buffer.from(value.replace(/\s+/g, ""), "hex"));

const reference = { environmentId: "env-1", coreId: "core-1", terminalId: "t7" };

test("round trips an empty upload and a landing path without adding a PTY write", () => {
  const upload: UpstreamRecord = {
    kind: "file_upload",
    mountId: 1,
    pasteId: 5,
    epoch: 3,
    name: "empty.txt",
    total: 0,
    offset: 0,
    data: new Uint8Array(),
  };
  const landed: DownstreamRecord = {
    kind: "file_uploaded",
    mountId: 1,
    pasteId: 5,
    result: "done",
    path: "/files/empty.txt",
  };
  expect(decodeTerminalRecords(encodeTerminalRecord(upload), "up")).toEqual([upload]);
  expect(decodeTerminalRecords(encodeTerminalRecord(landed), "down")).toEqual([landed]);
  expect(() => encodeTerminalRecord({ ...upload, name: "../elsewhere" })).toThrow(
    TerminalRecordError,
  );
});

const clientInstance = "00112233445566778899aabbccddeeff";
const upstream: UpstreamRecord[] = [
  { kind: "mount", mountId: 1, clientInstance, visible: true, reference },
  {
    kind: "mount",
    mountId: 4,
    clientInstance,
    visible: true,
    reference,
    initialGrid: { cols: 108, rows: 36 },
  },
  {
    kind: "mount",
    mountId: 2,
    clientInstance,
    visible: false,
    reference: { ...reference, terminalId: "dev/t3" },
  },
  { kind: "mount", mountId: 3, clientInstance, visible: true, reference, screenOnly: true },
  { kind: "unmount", mountId: 1 },
  { kind: "visibility", mountId: 7, visible: false },
  { kind: "take", mountId: 1, takeId: 9, cols: 120, rows: 40 },
  { kind: "resize", mountId: 1, epoch: 3, seq: 2, cols: 80, rows: 24 },
  {
    kind: "input",
    mountId: 1,
    epoch: 3,
    seq: 12,
    data: Uint8Array.of(0x41, 0x0d, 0xe4, 0xbd, 0xa0),
  },
  { kind: "input", mountId: 1, epoch: 3, seq: 14, data: Uint8Array.of(0x61), trace: true },
  {
    kind: "image",
    mountId: 1,
    pasteId: 5,
    epoch: 3,
    seq: 13,
    imageType: "image/png",
    total: 6,
    offset: 2,
    last: true,
    bracketed: true,
    data: Uint8Array.of(1, 2, 3, 4),
  },
  { kind: "paste_cancel", mountId: 1, pasteId: 5 },
  { kind: "budget", bytesPerSecond: 2 * 1024 * 1024 },
  { kind: "budget", bytesPerSecond: 0 },
  { kind: "cell", mountId: 1, width: 18, height: 36 },
  { kind: "colors", mountId: 1, fg: 0xededef, bg: 0x1d1d23, cursor: 0 },
  { kind: "colors", mountId: 1, fg: 0, bg: 0xffffff, cursor: 0xffffff },
  {
    kind: "reply",
    mountId: 1,
    epoch: 3,
    seq: 14,
    data: new TextEncoder().encode("\x1b_Gi=31;OK\x1b\\"),
  },
];

const downstream: DownstreamRecord[] = [
  { kind: "hello", version: 1, maxRecordBytes: MAX_TERMINAL_RECORD_BYTES },
  { kind: "hello", version: TERMINAL_RECORDS_VERSION, maxRecordBytes: MAX_TERMINAL_RECORD_BYTES },
  { kind: "mounted", mountId: 4 },
  { kind: "unmounted", mountId: 4, reason: "terminal_ended" },
  { kind: "output", mountId: 4, data: Uint8Array.from({ length: 256 }, (_, index) => index) },
  { kind: "size", mountId: 4, cols: 200, rows: 50 },
  { kind: "moved", mountId: 4, seq: 0, cols: 200, rows: 50 },
  { kind: "control", mountId: 4, epoch: 1, takeId: 0, take: "none", owner: "none", viewers: [] },
  {
    kind: "control",
    mountId: 4,
    epoch: 2,
    takeId: 9,
    take: "taken",
    grid: { cols: 120, rows: 40 },
    owner: "self",
    viewers: [{ kind: "device", name: "Ada 的 iPhone" }, { kind: "computer" }],
  },
  {
    kind: "control",
    mountId: 4,
    epoch: 3,
    takeId: 10,
    take: "conflict",
    owner: "other",
    holder: { kind: "device", name: null },
    sameDevice: true,
    viewers: [],
  },
  { kind: "paste", mountId: 4, pasteId: 5, result: "unsupported" },
  { kind: "paste", mountId: 4, pasteId: 6, result: "path_invalid" },
  { kind: "input_receipt", mountId: 4, seq: 12, result: "accepted" },
  { kind: "input_receipt", mountId: 4, seq: 13, result: "accepted", writtenAt: 1770000000000.5 },
  { kind: "input_receipt", mountId: 4, seq: 13, result: "rejected", reason: "stale_epoch" },
  { kind: "input_receipt", mountId: 4, seq: 14, result: "rejected", reason: "unmounted" },
  { kind: "end", reason: "access_revoked" },
];

describe("往返编解码", () => {
  test.each(upstream)("上行 $kind", (record) => {
    expect(decodeTerminalRecords(encodeTerminalRecord(record), "up")).toEqual([record]);
  });

  test.each(downstream)("下行 $kind", (record) => {
    expect(decodeTerminalRecords(encodeTerminalRecord(record), "down")).toEqual([record]);
  });

  test("一段字节可连续承载多条记录，顺序不变", () => {
    expect(decodeTerminalRecords(encodeTerminalRecords(downstream), "down")).toEqual(downstream);
  });

  test("线上字节与格式定义一致", () => {
    // Length 0x29 = type 1 + mountId 4 + clientInstance 16 + flags 1 + three str16 fields (2+5, 2+6, 2+2), hand-written field by field.
    expect(
      hex(
        encodeTerminalRecord({
          kind: "mount",
          mountId: 1,
          clientInstance,
          visible: true,
          reference,
        }),
      ),
    ).toBe(
      wire(
        "29000000 01 01000000 00112233445566778899aabbccddeeff 01 0500656e762d31 0600636f72652d31 02007437",
      ),
    );
    // SIGO-294: flags bit1 = screen-only (mobile).
    expect(
      hex(
        encodeTerminalRecord({
          kind: "mount",
          mountId: 1,
          clientInstance,
          visible: false,
          reference,
          screenOnly: true,
        }),
      ),
    ).toBe(
      wire(
        "29000000 01 01000000 00112233445566778899aabbccddeeff 02 0500656e762d31 0600636f72652d31 02007437",
      ),
    );
    // SIGO-300: input carries client sequence number (after epoch).
    expect(
      hex(
        encodeTerminalRecord({
          kind: "input",
          mountId: 2,
          epoch: 3,
          seq: 5,
          data: Uint8Array.of(0x41),
        }),
      ),
    ).toBe(wire("0e000000 06 02000000 03000000 05000000 41"));
    // Channel-level rate limit declaration 0x09 (no mountId): bytes per second, 0 for unlimited.
    expect(hex(encodeTerminalRecord({ kind: "budget", bytesPerSecond: 2 * 1024 * 1024 }))).toBe(
      wire("05000000 09 00002000"),
    );
    // Image chunks also carry a sequence number (after epoch), receipted per chunk (review B6).
    expect(
      hex(
        encodeTerminalRecord({
          kind: "image",
          mountId: 2,
          pasteId: 7,
          epoch: 3,
          seq: 6,
          imageType: "image/png",
          total: 2,
          offset: 0,
          last: true,
          bracketed: false,
          data: Uint8Array.of(0x89, 0x50),
        }),
      ),
    ).toBe(wire("1d000000 07 02000000 07000000 03000000 06000000 01 01 02000000 00000000 8950"));
    // Input receipt 0x49: result 1 accepted (reason 0), 2 rejected (reason 1 stale_epoch .. 4 unmounted).
    expect(
      hex(encodeTerminalRecord({ kind: "input_receipt", mountId: 2, seq: 5, result: "accepted" })),
    ).toBe(wire("0b000000 49 02000000 05000000 01 00"));
    expect(
      hex(
        encodeTerminalRecord({
          kind: "input_receipt",
          mountId: 2,
          seq: 6,
          result: "rejected",
          reason: "not_held",
        }),
      ),
    ).toBe(wire("0b000000 49 02000000 06000000 02 02"));
    expect(hex(encodeTerminalRecord({ kind: "size", mountId: 1, cols: 80, rows: 24 }))).toBe(
      wire("09000000 45 01000000 5000 1800"),
    );
    expect(hex(encodeTerminalRecord({ kind: "end", reason: "access_revoked" }))).toBe(
      wire("02000000 48 02"),
    );
    // SIGO-288: cancel image paste 0x08; result codes follow append order (done 1 .. path_invalid 6).
    expect(hex(encodeTerminalRecord({ kind: "paste_cancel", mountId: 2, pasteId: 7 }))).toBe(
      wire("09000000 08 02000000 07000000"),
    );
    expect(
      hex(encodeTerminalRecord({ kind: "paste", mountId: 2, pasteId: 7, result: "invalid" })),
    ).toBe(wire("0a000000 47 02000000 07000000 04"));
  });

  test("revision 2 records match the documented wire layout (SIGO-353)", () => {
    // cell 0x0a: mountId u32, width u16, height u16.
    expect(hex(encodeTerminalRecord({ kind: "cell", mountId: 2, width: 18, height: 36 }))).toBe(
      wire("09000000 0a 02000000 1200 2400"),
    );
    // reply 0x0b: mountId u32, epoch u32, seq u32 (input sequence space), bytes.
    expect(
      hex(
        encodeTerminalRecord({
          kind: "reply",
          mountId: 2,
          epoch: 3,
          seq: 7,
          data: Uint8Array.of(0x1b, 0x5f, 0x47),
        }),
      ),
    ).toBe(wire("10000000 0b 02000000 03000000 07000000 1b5f47"));
  });

  test("revision 7 colors match the documented wire layout", () => {
    // colors 0x11: mountId u32, fg u32, bg u32, cursor u32 (0xRRGGBB each).
    expect(
      hex(
        encodeTerminalRecord({
          kind: "colors",
          mountId: 2,
          fg: 0xededef,
          bg: 0x1d1d23,
          cursor: 0xffffff,
        }),
      ),
    ).toBe(wire("11000000 11 02000000 efeded00 231d1d00 ffffff00"));
  });

  test("流式读取：记录被拆在任意位置也能拼回", () => {
    const wire = encodeTerminalRecords(downstream);
    const reader = new TerminalRecordReader(decodeDownstreamRecord);
    const got: DownstreamRecord[] = [];
    for (let offset = 0; offset < wire.length; offset += 7)
      got.push(...reader.push(wire.subarray(offset, offset + 7)));
    reader.finish();
    expect(got).toEqual(downstream);
  });
});

describe("control grid (ADR-0095)", () => {
  const control = { kind: "control", mountId: 4, epoch: 2, owner: "self", viewers: [] } as const;
  const grid = { cols: 120, rows: 40 };

  test("states the PTY's grid on a granted take and on a correction", () => {
    expect(hex(encodeTerminalRecord({ ...control, takeId: 9, take: "taken", grid }))).toBe(
      wire("15000000 46 04000000 02000000 09000000 01 01 7800 2800 01 00"),
    );
    expect(hex(encodeTerminalRecord({ ...control, takeId: 0, take: "none", grid }))).toBe(
      wire("15000000 46 04000000 02000000 00000000 00 01 7800 2800 01 00"),
    );
  });

  test("refuses a granted take without a grid and a refused take with one", () => {
    expect(failure(() => encodeTerminalRecord({ ...control, takeId: 9, take: "taken" }))).toBe(
      "out_of_range",
    );
    expect(
      failure(() => encodeTerminalRecord({ ...control, takeId: 9, take: "conflict", grid })),
    ).toBe("out_of_range");
    const bare = bytes("11000000 46 04000000 02000000 09000000 01 00 01 00");
    expect(failure(() => decodeTerminalRecords(bare, "down"))).toBe("out_of_range");
  });
});

function failure(run: () => unknown) {
  try {
    run();
  } catch (error) {
    if (error instanceof TerminalRecordError) return error.code;
    throw error;
  }
  return "accepted";
}

describe("非法输入一律失败，不跳过继续", () => {
  test("截断：长度头不全、正文不全、记录内字段不全", () => {
    expect(failure(() => decodeTerminalRecords(bytes("0500"), "down"))).toBe("truncated");
    expect(failure(() => decodeTerminalRecords(bytes("09000000 45 01000000 5000"), "down"))).toBe(
      "truncated",
    );
    // Length declares 3 bytes, but size record needs 9 bytes of fields: intra-record truncation.
    expect(failure(() => decodeTerminalRecords(bytes("03000000 45 0100"), "down"))).toBe(
      "truncated",
    );
    // First record complete, second truncated: fail the entire batch without yielding the first record.
    const wire = Buffer.concat([
      encodeTerminalRecord({ kind: "mounted", mountId: 1 }),
      bytes("09000000 45"),
    ]);
    expect(failure(() => decodeTerminalRecords(wire, "down"))).toBe("truncated");
    const reader = new TerminalRecordReader(decodeDownstreamRecord);
    reader.push(bytes("09000000 45 01"));
    expect(failure(() => reader.finish())).toBe("truncated");
  });

  test("超长：长度超过单条上限即失败，不等正文到齐", () => {
    const length = Buffer.alloc(4);
    length.writeUInt32LE(MAX_TERMINAL_RECORD_BYTES + 1);
    expect(failure(() => new TerminalRecordReader(decodeDownstreamRecord).push(length))).toBe(
      "too_large",
    );
    expect(failure(() => decodeTerminalRecords(length, "up"))).toBe("too_large");
    expect(
      failure(() =>
        encodeTerminalRecord({
          kind: "output",
          mountId: 1,
          data: new Uint8Array(MAX_TERMINAL_OUTPUT_CHUNK_BYTES + 1),
        }),
      ),
    ).toBe("too_large");
    expect(
      failure(() =>
        decodeTerminalRecords(
          encodeTerminalRecord({
            kind: "input",
            mountId: 1,
            epoch: 1,
            seq: 1,
            data: new Uint8Array(MAX_TERMINAL_INPUT_CHUNK_BYTES),
          }),
          "up",
        ),
      ),
    ).toBe("accepted");
  });

  test("rejects a resume mount with an initial grid", () => {
    expect(
      failure(() =>
        encodeTerminalRecord({
          kind: "mount",
          mountId: 1,
          clientInstance,
          visible: true,
          reference,
          resume: {},
          initialGrid: { cols: 108, rows: 36 },
        }),
      ),
    ).toBe("out_of_range");
  });

  test("未知类型：没登记的类型码，以及另一方向的类型", () => {
    expect(failure(() => decodeTerminalRecords(bytes("01000000 7f"), "up"))).toBe("unknown_type");
    expect(failure(() => decodeTerminalRecords(bytes("01000000 00"), "down"))).toBe("unknown_type");
    // Downstream `mounted` appearing in upstream direction.
    const mounted = encodeTerminalRecord({ kind: "mounted", mountId: 1 });
    expect(failure(() => decodeTerminalRecords(mounted, "up"))).toBe("unknown_type");
    const input = encodeTerminalRecord({
      kind: "input",
      mountId: 1,
      epoch: 1,
      seq: 1,
      data: bytes("41"),
    });
    expect(failure(() => decodeTerminalRecords(input, "down"))).toBe("unknown_type");
  });

  test("a reply larger than its cap fails on both sides (SIGO-353)", () => {
    const record = {
      kind: "reply",
      mountId: 1,
      epoch: 1,
      seq: 1,
      data: new Uint8Array(MAX_TERMINAL_REPLY_BYTES + 1),
    } as const;
    expect(failure(() => encodeTerminalRecord(record))).toBe("too_large");
    const length = 13 + record.data.length;
    const raw = new Uint8Array(4 + length);
    const view = new DataView(raw.buffer);
    view.setUint32(0, length, true);
    raw.set([0x0b, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4);
    expect(failure(() => decodeTerminalRecords(raw, "up"))).toBe("too_large");
  });

  test.each([
    ["cell width 0", "up", "09000000 0a 01000000 0000 2400"],
    ["colors bg above 0xFFFFFF", "up", "11000000 11 01000000 00000000 00000001 00000000"],
    ["empty reply", "up", "0d000000 0b 01000000 01000000 01000000"],
    ["reply seq 0", "up", "0e000000 0b 01000000 01000000 00000000 1b"],
    ["mountId 为 0", "up", "05000000 02 00000000"],
    ["尺寸为 0 列", "down", "09000000 45 01000000 0000 1800"],
    [
      "mount 的未定义标志位",
      "up",
      "29000000 01 01000000 00112233445566778899aabbccddeeff 04 0500656e762d31 0600636f72652d31 02007437",
    ],
    ["可见性不是 0/1", "up", "06000000 03 01000000 02"],
    ["结束原因越界", "down", "02000000 48 ff"],
    ["卸载原因越界", "down", "06000000 43 01000000 ff"],
    [
      "终端地址不是合法引用",
      "up",
      "27000000 01 01000000 00112233445566778899aabbccddeeff 01 0500656e762d31 0600636f72652d31 0000",
    ],
    [
      "字符串不是 UTF-8",
      "up",
      "29000000 01 01000000 00112233445566778899aabbccddeeff 01 0500656e762dff 0600636f72652d31 02007437",
    ],
    ["定长记录尾部多余字节", "up", "06000000 02 01000000 00"],
    ["空的输出", "down", "05000000 44 01000000"],
    ["空的输入", "up", "0d000000 06 01000000 01000000 01000000"],
    ["输入序号为 0", "up", "0e000000 06 01000000 01000000 00000000 41"],
    ["回执结果越界", "down", "0b000000 49 01000000 01000000 03 00"],
    ["已写入的回执带拒绝原因", "down", "0b000000 49 01000000 01000000 01 01"],
    ["被拒的回执没有原因", "down", "0b000000 49 01000000 01000000 02 00"],
    ["拒绝原因越界", "down", "0b000000 49 01000000 01000000 02 06"],
    ["回执序号为 0", "down", "0b000000 49 01000000 00000000 01 00"],
    ["resize seq 0", "up", "11000000 05 01000000 01000000 00000000 5000 1800"],
    ["接管 takeId 为 0", "up", "0d000000 04 01000000 00000000 5000 1800"],
    // control: takeId is 0 yet carries a non-none take result.
    ["无 takeId 的接管结果", "down", "10000000 46 01000000 01000000 00000000 01 00 00"],
    // control: owner is other without a holder (the byte after sameDevice is viewers count 0, read as holder kind 0).
    ["持有者种类越界", "down", "11000000 46 01000000 01000000 00000000 00 02 00 00"],
  ] as const)("越界：%s", (_name, direction, wire) => {
    expect(failure(() => decodeTerminalRecords(bytes(wire), direction))).toBe("out_of_range");
  });

  test("colors outside 0..0xFFFFFF fail to encode", () => {
    const colors = { kind: "colors", mountId: 1, fg: 0, bg: 0, cursor: 0 } as const;
    expect(failure(() => encodeTerminalRecord({ ...colors, fg: -1 }))).toBe("out_of_range");
    expect(failure(() => encodeTerminalRecord({ ...colors, cursor: 0x1000000 }))).toBe(
      "out_of_range",
    );
    expect(failure(() => encodeTerminalRecord({ ...colors, bg: 0.5 }))).toBe("out_of_range");
  });

  test("图片分片越过声明的总长即失败", () => {
    const chunk = {
      kind: "image",
      mountId: 1,
      pasteId: 1,
      epoch: 1,
      seq: 1,
      imageType: "image/png",
      total: 4,
      offset: 2,
      last: false,
      bracketed: false,
      data: Uint8Array.of(1, 2, 3),
    } as const;
    expect(failure(() => encodeTerminalRecord(chunk))).toBe("out_of_range");
    // Final chunk does not end exactly at declared total length.
    expect(
      failure(() => encodeTerminalRecord({ ...chunk, offset: 0, last: true, data: bytes("01") })),
    ).toBe("out_of_range");
  });
});
