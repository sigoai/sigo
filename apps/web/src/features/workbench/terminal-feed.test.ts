// @vitest-environment node
import { CELL_WORDS, EXTRA_WORDS, INFO, INFO_WORDS } from "@sigo/terminal-engine/layout";
import {
  decodeTerminalRecords,
  encodeTerminalRecord,
  TERMINAL_RECORDS_VERSION,
  type DownstreamRecord,
  type UpstreamRecord,
} from "@sigo/terminals/contract";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";

import { TerminalFeed } from "./terminal-feed.ts";
import type { TerminalScreen, TerminalWorkerEvent } from "./terminal-port.ts";

const reference = {
  environmentId: "cb207d1c-6518-4b54-9d4b-1593219143d2",
  coreId: "core-1",
  terminalId: "main.shell",
};
const bytes = (text: string) => new TextEncoder().encode(text);

/** What each write drops from the history, what the program copied, and the parser's answers. */
let dropping = 0;
const answers: Uint8Array<ArrayBuffer>[] = [];
const copied: string[] = [];
afterEach(() => {
  dropping = 0;
  copied.length = 0;
  answers.length = 0;
});

/** A one-line parser: the screen's first cell holds the number of bytes, and each newline is one line of history. */
function createTerminal(cols: number, rows: number) {
  let written = 0;
  let scrollback = 0;
  return {
    writeCounting(data: Uint8Array) {
      scrollback += data.filter((byte) => byte === 10).length;
      written += data.byteLength;
      return dropping;
    },
    setCellSize() {},
    encodeMouse: ({ x, y }: { x: number; y: number }) => bytes(`${x},${y}`),
    search: () => ({
      total: 2,
      matches: [{ start: { x: 1, y: 0 }, end: { x: 2, y: 0 } }],
    }),
    resize(nextCols: number, nextRows: number) {
      cols = nextCols;
      rows = nextRows;
    },
    takeScreen() {
      const info = new Uint32Array(INFO_WORDS);
      info[INFO.cols] = cols;
      info[INFO.rows] = rows;
      info[INFO.scrollback] = scrollback;
      const cells = new Uint32Array(cols * rows * CELL_WORDS);
      cells[0] = written;
      return {
        info,
        rows: Uint16Array.from({ length: rows }, (_, row) => row),
        cells,
        extras: new Uint32Array(rows * EXTRA_WORDS),
      };
    },
    history: () => ({
      start: 0,
      rows: 0,
      cols,
      cells: new Uint32Array(0),
      extras: new Uint32Array(0),
    }),
    encodeKey: ({ text }: { text: string }) => bytes(text),
    inputModes: () => ({ bracketedPaste: written > 0, kittyFlags: 0 }),
    placements: () => new Uint32Array(0),
    image: () => undefined,
    takeAnswers: () => answers.splice(0),
    takeEvents: () =>
      copied
        .splice(0)
        .map((text) => ({ kind: "clipboard" as const, target: "standard" as const, text })),
    free() {},
  };
}

function setup() {
  const events: TerminalWorkerEvent[] = [];
  const feed = new TerminalFeed({ createTerminal, post: (event) => events.push(event) });
  return {
    feed,
    events,
    screens: () =>
      events.flatMap((event): TerminalScreen[] => (event.kind === "screen" ? [event.screen] : [])),
    /** The channel Worker's end of a new records stream. */
    connect() {
      const { port1, port2 } = new MessageChannel();
      const sent: UpstreamRecord[] = [];
      let pulls = 0;
      // The consumer pulls once after `open` and once after each parsed message.
      let expected = 1;
      port1.addEventListener(
        "message",
        ({ data }: MessageEvent<{ kind: string; bytes?: ArrayBuffer }>) => {
          if (data.kind === "pull") pulls += 1;
          if (data.bytes) sent.push(...decodeTerminalRecords(new Uint8Array(data.bytes), "up"));
        },
      );
      port1.start();
      onTestFinished(() => port1.close());
      feed.handle({ kind: "open", reference, clientInstance: "11".repeat(16) }, port2);
      port1.postMessage({ kind: "open" });
      return {
        sent,
        close: (error: string) => port1.postMessage({ kind: "error", error }),
        async receive(...records: DownstreamRecord[]) {
          expected += records.length;
          for (const record of records) {
            const data = encodeTerminalRecord(record);
            port1.postMessage({ kind: "data", bytes: data.buffer });
          }
          await vi.waitFor(() => expect(pulls).toBe(expected));
        },
        async output(text: string, times: { sentAt: number; arrivedAt: number }) {
          expected += 1;
          const data = encodeTerminalRecord({ kind: "output", mountId: 1, data: bytes(text) });
          port1.postMessage({ kind: "data", bytes: data.buffer, ...times });
          await vi.waitFor(() => expect(pulls).toBe(expected));
        },
      };
    },
  };
}

const hello: DownstreamRecord = {
  kind: "hello",
  version: TERMINAL_RECORDS_VERSION,
  maxRecordBytes: 65_600,
};

test("the page gets one screen at a time, and the next one holds everything since", async () => {
  const { feed, screens, connect } = setup();
  const stream = connect();
  await stream.receive(hello);
  feed.handle({ kind: "window", window: { top: "latest", rows: 1 } });
  feed.handle({ kind: "send", actions: [{ kind: "mount", cols: 80, rows: 24, visible: true }] });
  await stream.receive(
    { kind: "mounted", mountId: 1 },
    { kind: "size", mountId: 1, cols: 3, rows: 1 },
    { kind: "output", mountId: 1, data: bytes("ab") },
    { kind: "output", mountId: 1, data: bytes("cd") },
    { kind: "output", mountId: 1, data: bytes("ef") },
  );
  expect(screens().map(({ update }) => update.cells[0])).toEqual([2]);
  feed.handle({ kind: "drawn" });
  expect(screens().map(({ update }) => update.cells[0])).toEqual([2, 6]);
  feed.handle({ kind: "drawn" });
  expect(screens()).toHaveLength(2);
});

test("output sent again with fewer lines than before says that earlier output is gone", async () => {
  const { feed, screens, connect } = setup();
  feed.handle({ kind: "window", window: { top: "latest", rows: 1 } });
  const stream = connect();
  await stream.receive(hello);
  const replay = async (mountId: number, output: string) => {
    feed.handle({ kind: "send", actions: [{ kind: "mount", cols: 80, rows: 24, visible: true }] });
    await stream.receive(
      { kind: "size", mountId, cols: 3, rows: 1 },
      { kind: "resume_started", mountId, id: `stream-${mountId}`, offset: 0, snapshot: true },
      { kind: "output", mountId, data: bytes(output) },
    );
    feed.handle({ kind: "drawn" });
    return screens().at(-1)?.trimmed;
  };
  expect(await replay(1, "1\n2\n3\n4")).toBe(false);
  expect(await replay(2, "3\n4")).toBe(true);
  // The computer sent everything this time.
  expect(await replay(3, "1\n2\n3\n4")).toBe(false);
});

test("a new stream resumes after the last byte parsed, and a snapshot replaces the output", async () => {
  const { feed, events, screens, connect } = setup();
  feed.handle({ kind: "window", window: { top: "latest", rows: 1 } });
  const first = connect();
  await first.receive(hello);
  feed.handle({ kind: "send", actions: [{ kind: "mount", cols: 80, rows: 24, visible: true }] });
  await first.receive(
    { kind: "size", mountId: 1, cols: 3, rows: 1 },
    { kind: "resume_started", mountId: 1, id: "stream", offset: 10, snapshot: true },
    { kind: "output", mountId: 1, data: bytes("abc") },
  );
  await vi.waitFor(() =>
    expect(first.sent).toEqual([
      {
        kind: "mount",
        mountId: 1,
        clientInstance: "11".repeat(16),
        visible: true,
        reference,
        grid: { cols: 80, rows: 24 },
        resume: {},
      },
    ]),
  );
  first.close("hidden");
  await vi.waitFor(() => expect(events).toContainEqual({ kind: "closed", reason: "hidden" }));

  const second = connect();
  await second.receive(hello);
  feed.handle({ kind: "send", actions: [{ kind: "mount", cols: 80, rows: 24, visible: true }] });
  await vi.waitFor(() =>
    expect(second.sent).toMatchObject([
      { kind: "mount", mountId: 2, resume: { cursor: { id: "stream", offset: 13 } } },
    ]),
  );
  feed.handle({ kind: "drawn" });
  await second.receive(
    { kind: "resume_started", mountId: 2, id: "stream", offset: 13, snapshot: false },
    { kind: "output", mountId: 1, data: bytes("late record of the old mount") },
    { kind: "output", mountId: 2, data: bytes("d") },
  );
  expect(screens().at(-1)?.update.cells[0]).toBe(4);
  feed.handle({ kind: "drawn" });
  await second.receive(
    { kind: "resume_started", mountId: 2, id: "other", offset: 0, snapshot: true },
    { kind: "output", mountId: 2, data: bytes("xy") },
  );
  expect(screens().at(-1)?.update.cells[0]).toBe(2);
});

test("another record revision is reported, and a broken stream closes", async () => {
  const { events, connect } = setup();
  const stream = connect();
  await stream.receive({ ...hello, version: TERMINAL_RECORDS_VERSION + 1 });
  expect(events).toEqual([{ kind: "hello", supported: false }]);
  await stream.receive({ ...hello, version: TERMINAL_RECORDS_VERSION });
  const broken = connect();
  // An upstream record is not valid downstream.
  void broken
    .receive({ kind: "unmount", mountId: 1 } as unknown as DownstreamRecord)
    .catch(() => {});
  await vi.waitFor(() => expect(events.at(-1)).toEqual({ kind: "closed", reason: "closed" }));
});

test("typed input is resolved after the output before it, and moves keep their place", async () => {
  const { feed, events, connect } = setup();
  const stream = connect();
  await stream.receive(hello);
  feed.handle({ kind: "send", actions: [{ kind: "mount", cols: 80, rows: 24, visible: true }] });
  const paste = { kind: "paste", text: "p" } as const;
  feed.handle({ kind: "type", input: paste });
  await stream.receive(
    { kind: "moved", mountId: 1, seq: 2, cols: 100, rows: 30 },
    { kind: "control", mountId: 1, epoch: 2, takeId: 0, take: "none", viewers: [], owner: "none" },
    { kind: "output", mountId: 1, data: bytes("x") },
  );
  feed.handle({ kind: "type", input: paste });
  expect(events.slice(1)).toMatchObject([
    { kind: "typed", input: paste, modes: { bracketedPaste: false } },
    { kind: "moved", seq: 2, cols: 100, rows: 30 },
    { kind: "control" },
    { kind: "typed", input: paste, modes: { bracketedPaste: true } },
  ]);
});

test("a large paste goes out as the computer confirms it, and later actions wait behind it", async () => {
  const { feed, connect } = setup();
  const stream = connect();
  await stream.receive(hello);
  const inputs = Array.from({ length: 40 }, (_, index) => ({
    kind: "input" as const,
    epoch: 1,
    seq: index + 1,
    data: bytes("p"),
  }));
  feed.handle({
    kind: "send",
    actions: [
      { kind: "mount", cols: 80, rows: 24, visible: true },
      ...inputs,
      { kind: "resize", epoch: 1, seq: 1, cols: 90, rows: 20 },
    ],
  });
  const sent = () => stream.sent.flatMap((record) => (record.kind === "input" ? [record.seq] : []));
  await vi.waitFor(() => expect(sent()).toHaveLength(16));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sent()).toHaveLength(16);
  for (const { seq } of inputs)
    await stream.receive({ kind: "input_receipt", mountId: 1, seq, result: "accepted" });
  await vi.waitFor(() => expect(stream.sent.at(-1)?.kind).toBe("resize"));
  expect(sent()).toEqual(inputs.map(({ seq }) => seq));
});

test("lines keep their numbers when older ones are dropped, for screens, reads and matches", async () => {
  const { feed, events, screens, connect } = setup();
  const stream = connect();
  await stream.receive(hello);
  feed.handle({ kind: "window", window: { top: "latest", rows: 1 } });
  feed.handle({ kind: "send", actions: [{ kind: "mount", cols: 80, rows: 24, visible: true }] });
  dropping = 5;
  await stream.receive(
    { kind: "size", mountId: 1, cols: 3, rows: 1 },
    { kind: "output", mountId: 1, data: bytes("ab") },
  );
  expect(screens()).toMatchObject([{ top: 5, first: 5, total: 1 }]);
  feed.handle({ kind: "lines", id: 1, first: 5, last: 5, whole: false });
  feed.handle({ kind: "search", id: 2, query: "b", caseSensitive: false, limit: 10 });
  expect(events).toMatchObject([
    ...events.slice(0, -2),
    { kind: "lines", id: 1, lines: { top: 5, cols: 3 } },
    { kind: "matches", id: 2, found: { total: 2, matches: Uint32Array.of(5, 1, 5, 2) } },
  ]);
});

test("another width gives the lines new numbers, and output alone does not", async () => {
  const { feed, screens, connect } = setup();
  const stream = connect();
  await stream.receive(hello);
  feed.handle({ kind: "window", window: { top: "latest", rows: 1 } });
  feed.handle({ kind: "send", actions: [{ kind: "mount", cols: 80, rows: 24, visible: true }] });
  for (const cols of [3, 3, 4]) {
    await stream.receive(
      { kind: "size", mountId: 1, cols, rows: 1 },
      { kind: "output", mountId: 1, data: bytes("a") },
    );
    feed.handle({ kind: "drawn" });
  }
  const numbers = [...new Set(screens().map(({ numbering }) => numbering))];
  expect(numbers).toHaveLength(2);
  expect(screens().at(-1)?.output).toBe(3);
});

test("a program's copy reaches the page only after stored output, and mouse reports are encoded", async () => {
  const { feed, events, connect } = setup();
  const stream = connect();
  await stream.receive(hello);
  feed.handle({ kind: "send", actions: [{ kind: "mount", cols: 80, rows: 24, visible: true }] });
  copied.push("old");
  await stream.receive({ kind: "output", mountId: 1, data: bytes("a") });
  await stream.receive({ kind: "input_receipt", mountId: 1, seq: 1, result: "accepted" } as never);
  copied.push("new");
  await stream.receive({ kind: "output", mountId: 1, data: bytes("b") });
  const report = { action: 0, button: 1, mods: 0, x: 4, y: 7 } as const;
  feed.handle({ kind: "mouse", report, press: true, cellWidth: 8, cellHeight: 16 });
  expect(events.filter(({ kind }) => kind === "copied")).toEqual([{ kind: "copied", text: "new" }]);
  expect(events.at(-1)).toEqual({ kind: "mouse", bytes: bytes("4,7"), press: true });
});

test("image chunks go out in order with the program's paste mode, and the page hears the answers", async () => {
  const { feed, events, connect } = setup();
  const stream = connect();
  await stream.receive(hello);
  feed.handle({ kind: "send", actions: [{ kind: "mount", cols: 80, rows: 24, visible: true }] });
  await stream.receive({ kind: "output", mountId: 1, data: bytes("x") });
  const chunk = {
    kind: "image",
    pasteId: 4,
    epoch: 1,
    imageType: "image/png",
    total: 2,
  } as const;
  feed.handle({
    kind: "send",
    actions: [
      { ...chunk, seq: 1, offset: 0, last: false, data: bytes("a") },
      { kind: "input", epoch: 1, seq: 2, data: bytes("k") },
      { ...chunk, seq: 3, offset: 1, last: true, data: bytes("b") },
      { kind: "paste_cancel", pasteId: 4 },
    ],
  });
  await vi.waitFor(() => expect(stream.sent).toHaveLength(5));
  expect(stream.sent.slice(1)).toMatchObject([
    { kind: "image", mountId: 1, pasteId: 4, seq: 1, bracketed: true },
    { kind: "input", seq: 2 },
    { kind: "image", mountId: 1, pasteId: 4, seq: 3, last: true, bracketed: true },
    { kind: "paste_cancel", mountId: 1, pasteId: 4 },
  ]);
  await stream.receive(
    { kind: "input_receipt", mountId: 1, seq: 1, result: "accepted" },
    { kind: "input_receipt", mountId: 1, seq: 3, result: "rejected", reason: "stale_epoch" },
    { kind: "paste", mountId: 1, pasteId: 4, result: "rejected" },
  );
  expect(events.slice(-3)).toEqual([
    { kind: "image-receipt", seq: 1, accepted: true },
    { kind: "image-receipt", seq: 3, accepted: false },
    { kind: "image-result", pasteId: 4, result: "rejected" },
  ]);
});

test("a program's question about images is answered once, and never one in stored output", async () => {
  const { feed, events, connect } = setup();
  const stream = connect();
  await stream.receive(hello);
  feed.handle({ kind: "send", actions: [{ kind: "mount", cols: 80, rows: 24, visible: true }] });
  answers.push(bytes("old"));
  await stream.receive({ kind: "output", mountId: 1, data: bytes("a") });
  await stream.receive({ kind: "input_receipt", mountId: 1, seq: 1, result: "accepted" });
  answers.push(bytes("new"));
  await stream.receive({ kind: "output", mountId: 1, data: bytes("b") });
  await stream.receive({ kind: "output", mountId: 1, data: bytes("c") });
  expect(events.filter(({ kind }) => kind === "answers")).toEqual([
    { kind: "answers", answers: [bytes("new")] },
  ]);
});

test("a screen has the channel's times of its first new output, and none without output", async () => {
  const { feed, screens, connect } = setup();
  const stream = connect();
  await stream.receive(hello);
  feed.handle({ kind: "window", window: { top: "latest", rows: 1 } });
  feed.handle({ kind: "send", actions: [{ kind: "mount", cols: 80, rows: 24, visible: true }] });
  await stream.receive(
    { kind: "mounted", mountId: 1 },
    { kind: "size", mountId: 1, cols: 3, rows: 1 },
  );
  await stream.output("a", { sentAt: 1, arrivedAt: 2 });
  await stream.output("b", { sentAt: 3, arrivedAt: 4 });
  await stream.output("c", { sentAt: 5, arrivedAt: 6 });
  feed.handle({ kind: "drawn" });
  feed.handle({ kind: "window", window: { top: "latest", rows: 2 } });
  feed.handle({ kind: "drawn" });
  expect(screens().map(({ times }) => times)).toEqual([
    { sentAt: 1, arrivedAt: 2 },
    { sentAt: 3, arrivedAt: 4 },
    undefined,
  ]);
});

test("reporting the same window again composes no screen, so the next output is drawn at once", async () => {
  const { feed, screens, connect } = setup();
  const stream = connect();
  await stream.receive(hello);
  feed.handle({ kind: "window", window: { top: "latest", rows: 1 } });
  feed.handle({ kind: "send", actions: [{ kind: "mount", cols: 80, rows: 24, visible: true }] });
  await stream.receive(
    { kind: "mounted", mountId: 1 },
    { kind: "size", mountId: 1, cols: 3, rows: 1 },
    { kind: "output", mountId: 1, data: bytes("ab") },
  );
  feed.handle({ kind: "drawn" });
  const before = screens().length;

  // Every key scrolls to the latest line, which reports the window that is already shown.
  feed.handle({ kind: "window", window: { top: "latest", rows: 1 } });
  expect(screens()).toHaveLength(before);

  await stream.receive({ kind: "output", mountId: 1, data: bytes("c") });
  expect(screens()).toHaveLength(before + 1);
  feed.handle({ kind: "drawn" });
  feed.handle({ kind: "window", window: { top: "latest", rows: 2 } });
  expect(screens()).toHaveLength(before + 2);
});
