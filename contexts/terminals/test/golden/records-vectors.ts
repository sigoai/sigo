import { encodeBytes, fromHex, toHex } from "@sigo/golden-vectors/io";

import {
  CHANNEL_END_REASONS,
  decodeTerminalRecords,
  encodeTerminalRecord,
  INPUT_REJECTIONS,
  MAX_TERMINAL_RECORD_BYTES,
  PASTE_RESULTS,
  TERMINAL_RECORDS_VERSION,
  TerminalRecordError,
  UNMOUNT_REASONS,
  type DownstreamRecord,
  type RecordDirection,
  type TerminalRecord,
  type UpstreamRecord,
} from "../../src/contract.ts";

// Generator for `terminal-records/records.json`: every upstream and downstream record type
// with its exact wire bytes, plus decode and encode failures.

export const RECORDS_VECTORS = "terminal-records/records.json";

const reference = { environmentId: "env-1", coreId: "core-1", terminalId: "t7" };
const clientInstance = "00112233445566778899aabbccddeeff";
const grid = { cols: 108, rows: 36 };
const utf8 = (text: string) => new TextEncoder().encode(text);

const REVISIONS: Record<number, number> = {
  0x0a: 2,
  0x0b: 2,
  0x0c: 3,
  0x4a: 3,
  0x0d: 4,
  0x4b: 4,
  0x0e: 5,
  0x0f: 5,
  0x4c: 5,
  0x11: 7,
};

type Named<T> = [name: string, record: T];

export const UPSTREAM: Named<UpstreamRecord>[] = [
  ["mount", { kind: "mount", mountId: 1, clientInstance, visible: true, reference, grid }],
  [
    "mount-hidden-screen-only",
    {
      kind: "mount",
      mountId: 2,
      clientInstance,
      visible: false,
      screenOnly: true,
      reference: { environmentId: "環境", coreId: "core-1", terminalId: "dev/t3" },
      grid: { cols: 1, rows: 65_535 },
    },
  ],
  [
    "mount-resume-without-cursor",
    { kind: "mount", mountId: 4, clientInstance, visible: true, reference, grid, resume: {} },
  ],
  [
    "mount-resume-with-cursor",
    {
      kind: "mount",
      mountId: 5,
      clientInstance,
      visible: true,
      reference,
      grid,
      resume: { cursor: { id: "s-9f2c", offset: 1_048_576 } },
    },
  ],
  ["unmount", { kind: "unmount", mountId: 1 }],
  ["visibility", { kind: "visibility", mountId: 7, visible: false }],
  ["take", { kind: "take", mountId: 1, takeId: 9, cols: 120, rows: 40 }],
  ["take-resume", { kind: "take", mountId: 1, takeId: 10, cols: 120, rows: 40, resume: true }],
  ["resize", { kind: "resize", mountId: 1, epoch: 3, seq: 2, cols: 80, rows: 24 }],
  [
    "input",
    {
      kind: "input",
      mountId: 1,
      epoch: 3,
      seq: 12,
      data: Uint8Array.of(0x41, 0x0d, 0xe4, 0xbd, 0xa0),
    },
  ],
  [
    "input-traced",
    { kind: "input", mountId: 1, epoch: 3, seq: 13, data: Uint8Array.of(0x61), trace: true },
  ],
  [
    "image-last-bracketed",
    {
      kind: "image",
      mountId: 1,
      pasteId: 5,
      epoch: 3,
      seq: 14,
      imageType: "image/png",
      total: 6,
      offset: 2,
      last: true,
      bracketed: true,
      data: Uint8Array.of(1, 2, 3, 4),
    },
  ],
  [
    "image-first-chunk",
    {
      kind: "image",
      mountId: 1,
      pasteId: 6,
      epoch: 3,
      seq: 15,
      imageType: "image/webp",
      total: 10,
      offset: 0,
      last: false,
      bracketed: false,
      data: Uint8Array.of(9, 8, 7),
    },
  ],
  ["paste-cancel", { kind: "paste_cancel", mountId: 1, pasteId: 5 }],
  ["budget", { kind: "budget", bytesPerSecond: 2 * 1024 * 1024 }],
  ["budget-unlimited", { kind: "budget", bytesPerSecond: 0 }],
  ["cell", { kind: "cell", mountId: 1, width: 18, height: 36 }],
  ["reply", { kind: "reply", mountId: 1, epoch: 3, seq: 16, data: utf8("\x1b_Gi=31;OK\x1b\\") }],
  [
    "file-upload",
    {
      kind: "file_upload",
      mountId: 1,
      pasteId: 7,
      epoch: 3,
      name: "notes.txt",
      total: 5,
      offset: 0,
      data: utf8("hello"),
    },
  ],
  [
    "file-upload-empty",
    {
      kind: "file_upload",
      mountId: 1,
      pasteId: 8,
      epoch: 3,
      name: "empty.txt",
      total: 0,
      offset: 0,
      data: new Uint8Array(),
    },
  ],
  ["colors", { kind: "colors", mountId: 1, fg: 0xededef, bg: 0x1d1d23, cursor: 0 }],
];

export const DOWNSTREAM: Named<DownstreamRecord>[] = [
  [
    "hello",
    { kind: "hello", version: TERMINAL_RECORDS_VERSION, maxRecordBytes: MAX_TERMINAL_RECORD_BYTES },
  ],
  ["hello-revision-6", { kind: "hello", version: 6, maxRecordBytes: MAX_TERMINAL_RECORD_BYTES }],
  ["mounted", { kind: "mounted", mountId: 4 }],
  [
    "resume-started",
    { kind: "resume_started", mountId: 4, id: "s-9f2c", offset: 1_048_576, snapshot: false },
  ],
  [
    "resume-started-snapshot",
    { kind: "resume_started", mountId: 4, id: "s-9f2d", offset: 0, snapshot: true },
  ],
  ...UNMOUNT_REASONS.map((reason): Named<DownstreamRecord> => [
    `unmounted-${reason}`,
    { kind: "unmounted", mountId: 4, reason },
  ]),
  [
    "output",
    { kind: "output", mountId: 4, data: Uint8Array.from({ length: 256 }, (_, index) => index) },
  ],
  ["size", { kind: "size", mountId: 4, cols: 200, rows: 50 }],
  ["moved", { kind: "moved", mountId: 4, seq: 3, cols: 200, rows: 50 }],
  [
    "control-none",
    { kind: "control", mountId: 4, epoch: 1, takeId: 0, take: "none", owner: "none", viewers: [] },
  ],
  [
    "control-self-with-viewers",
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
  ],
  [
    "control-self-moved-pty",
    {
      kind: "control",
      mountId: 4,
      epoch: 2,
      takeId: 0,
      take: "none",
      grid: { cols: 200, rows: 120 },
      owner: "self",
      viewers: [],
    },
  ],
  [
    "control-other-unnamed-device",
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
  ],
  [
    "control-other-computer-unavailable",
    {
      kind: "control",
      mountId: 4,
      epoch: 4,
      takeId: 11,
      take: "unavailable",
      owner: "other",
      holder: { kind: "computer" },
      sameDevice: false,
      viewers: [{ kind: "device", name: "" }],
    },
  ],
  ...PASTE_RESULTS.map((result): Named<DownstreamRecord> => [
    `paste-${result}`,
    { kind: "paste", mountId: 4, pasteId: 5, result },
  ]),
  ...CHANNEL_END_REASONS.map((reason): Named<DownstreamRecord> => [
    `end-${reason}`,
    { kind: "end", reason },
  ]),
  ["input-receipt-accepted", { kind: "input_receipt", mountId: 4, seq: 12, result: "accepted" }],
  [
    "input-receipt-timestamped",
    {
      kind: "input_receipt",
      mountId: 4,
      seq: 13,
      result: "accepted",
      writtenAt: 1_770_000_000_000.5,
    },
  ],
  ...INPUT_REJECTIONS.map((reason): Named<DownstreamRecord> => [
    `input-receipt-${reason}`,
    { kind: "input_receipt", mountId: 4, seq: 14, result: "rejected", reason },
  ]),
  [
    "file-uploaded-progress",
    { kind: "file_uploaded", mountId: 4, pasteId: 7, result: "progress", received: 4096 },
  ],
  [
    "file-uploaded-done",
    { kind: "file_uploaded", mountId: 4, pasteId: 7, result: "done", path: "/tmp/sigo/notes.txt" },
  ],
  ...(["rejected", "failed", "unsupported"] as const).map((result): Named<DownstreamRecord> => [
    `file-uploaded-${result}`,
    { kind: "file_uploaded", mountId: 4, pasteId: 7, result },
  ]),
];

/** Malformed wire bytes: one record batch per vector, decoded as a whole. */
export const DECODE_FAILURES: { name: string; direction: RecordDirection; bytes: string }[] = [
  { name: "empty-record", direction: "up", bytes: "00000000" },
  { name: "length-over-limit", direction: "down", bytes: "4100010044" },
  { name: "truncated-record", direction: "up", bytes: "0e000000060200000003000000050000" },
  { name: "truncated-length-prefix", direction: "down", bytes: "050000" },
  { name: "downstream-code-upstream", direction: "up", bytes: "050000004204000000" },
  { name: "upstream-code-downstream", direction: "down", bytes: "050000000201000000" },
  { name: "unassigned-upstream-code", direction: "up", bytes: "050000001201000000" },
  { name: "unassigned-downstream-code", direction: "down", bytes: "050000004e04000000" },
  { name: "moved-code-on-a-hello-body", direction: "down", bytes: "070000004d010001000000" },
  { name: "zero-mount-id", direction: "up", bytes: "050000000200000000" },
  { name: "trailing-field-bytes", direction: "up", bytes: "06000000020100000000" },
  {
    name: "empty-input",
    direction: "up",
    bytes: "0d000000 06 01000000 03000000 05000000".replaceAll(" ", ""),
  },
  {
    name: "zero-input-seq",
    direction: "up",
    bytes: "0e000000 06 01000000 03000000 00000000 41".replaceAll(" ", ""),
  },
  { name: "unknown-receipt-result", direction: "down", bytes: "0b00000049040000000c0000000300" },
  { name: "unknown-rejection-reason", direction: "down", bytes: "0b00000049040000000c0000000206" },
  {
    name: "accepted-receipt-with-reason",
    direction: "down",
    bytes: "0b00000049040000000c0000000101",
  },
  { name: "unknown-end-reason", direction: "down", bytes: "020000004807" },
  {
    name: "zero-grid",
    direction: "down",
    bytes: "0900000045040000000000 3200".replaceAll(" ", ""),
  },
  {
    name: "taken-without-grid",
    direction: "down",
    bytes: "11000000 46 04000000 02000000 09000000 01 00 01 00".replaceAll(" ", ""),
  },
  {
    name: "refused-take-with-grid",
    direction: "down",
    bytes: "15000000 46 04000000 02000000 09000000 02 01 7800 2800 00 00".replaceAll(" ", ""),
  },
  {
    name: "truncated-client-instance",
    direction: "up",
    bytes: "0c000000 01 01000000 00112233445566".replaceAll(" ", ""),
  },
  // What revision 9 sent: a mount must state the grid that the client measured.
  {
    name: "mount-without-grid",
    direction: "up",
    bytes:
      "29000000 01 01000000 00112233445566778899aabbccddeeff 01 0500656e762d31 0600636f72652d31 02007437".replaceAll(
        " ",
        "",
      ),
  },
  {
    name: "resume-mount-without-grid",
    direction: "up",
    bytes:
      "2a000000 0e 01000000 00112233445566778899aabbccddeeff 01 0500656e762d31 0600636f72652d31 02007437 00".replaceAll(
        " ",
        "",
      ),
  },
  {
    name: "mount-zero-grid",
    direction: "up",
    bytes:
      "2d000000 01 01000000 00112233445566778899aabbccddeeff 01 0500656e762d31 0600636f72652d31 02007437 0000 1800".replaceAll(
        " ",
        "",
      ),
  },
  {
    name: "retired-initial-grid-mount",
    direction: "up",
    bytes:
      "2d000000 10 01000000 00112233445566778899aabbccddeeff 01 0500656e762d31 0600636f72652d31 02007437 5000 1800".replaceAll(
        " ",
        "",
      ),
  },
  { name: "visibility-not-boolean", direction: "up", bytes: "06000000030700000002" },
];

/** Records the encoder refuses. */
export const ENCODE_FAILURES: Named<TerminalRecord>[] = [
  ["input-empty", { kind: "input", mountId: 1, epoch: 3, seq: 1, data: new Uint8Array() }],
  ["input-zero-seq", { kind: "input", mountId: 1, epoch: 3, seq: 0, data: Uint8Array.of(0x41) }],
  ["reply-over-limit", { kind: "reply", mountId: 1, epoch: 3, seq: 1, data: new Uint8Array(4097) }],
  ["take-zero-take-id", { kind: "take", mountId: 1, takeId: 0, cols: 80, rows: 24 }],
  ["resize-zero-cols", { kind: "resize", mountId: 1, epoch: 3, seq: 2, cols: 0, rows: 24 }],
  ["cell-zero-width", { kind: "cell", mountId: 1, width: 0, height: 36 }],
  ["colors-over-24-bit", { kind: "colors", mountId: 1, fg: 0x1000000, bg: 0, cursor: 0 }],
  [
    "mount-zero-cols",
    {
      kind: "mount",
      mountId: 1,
      clientInstance,
      visible: true,
      reference,
      grid: { cols: 0, rows: 24 },
    },
  ],
  [
    "mount-short-client-instance",
    { kind: "mount", mountId: 1, clientInstance: "00ff", visible: true, reference, grid },
  ],
  [
    "file-upload-path-name",
    {
      kind: "file_upload",
      mountId: 1,
      pasteId: 5,
      epoch: 3,
      name: "../elsewhere",
      total: 1,
      offset: 0,
      data: Uint8Array.of(1),
    },
  ],
  [
    "image-last-mismatch",
    {
      kind: "image",
      mountId: 1,
      pasteId: 5,
      epoch: 3,
      seq: 1,
      imageType: "image/png",
      total: 6,
      offset: 0,
      last: true,
      bracketed: false,
      data: Uint8Array.of(1),
    },
  ],
  ["budget-negative", { kind: "budget", bytesPerSecond: -1 }],
];

export function failureCode(run: () => unknown): string {
  try {
    run();
  } catch (error: unknown) {
    if (error instanceof TerminalRecordError) return error.code;
    throw error;
  }
  throw new Error("Expected a terminal record failure.");
}

function recordVector(direction: RecordDirection, [name, record]: Named<TerminalRecord>) {
  const bytes = encodeTerminalRecord(record);
  const [decoded] =
    direction === "up" ? decodeTerminalRecords(bytes, "up") : decodeTerminalRecords(bytes, "down");
  const type = bytes[4] ?? 0;
  return {
    name,
    direction,
    type,
    revision: REVISIONS[type] ?? 1,
    record: encodeBytes(decoded),
    bytes: toHex(bytes),
  };
}

export function recordsVectors() {
  const records = [
    ...UPSTREAM.map((item) => recordVector("up", item)),
    ...DOWNSTREAM.map((item) => recordVector("down", item)),
  ];
  return {
    description:
      'Terminal records (contexts/terminals/src/records/format.ts): u32 LE length, u8 type, little-endian fields; str16 is u16 LE byte length plus UTF-8. `record` is the decoded value (byte arrays as {"$hex"}); encoding it yields `bytes`, and decoding `bytes` in `direction` yields it. `revision` is the first record-set revision with that type.',
    version: TERMINAL_RECORDS_VERSION,
    records,
    batch: {
      direction: "down",
      bytes: toHex(
        Uint8Array.from(
          records
            .filter(({ direction }) => direction === "down")
            .flatMap(({ bytes }) => Array.from(fromHex(bytes))),
        ),
      ),
      count: DOWNSTREAM.length,
    },
    decodeFailures: DECODE_FAILURES.map(({ name, direction, bytes }) => ({
      name,
      direction,
      bytes,
      error: failureCode(() =>
        direction === "up"
          ? decodeTerminalRecords(fromHex(bytes), "up")
          : decodeTerminalRecords(fromHex(bytes), "down"),
      ),
    })),
    encodeFailures: ENCODE_FAILURES.map(([name, record]) => ({
      name,
      record: encodeBytes(record),
      error: failureCode(() => encodeTerminalRecord(record)),
    })),
  };
}
