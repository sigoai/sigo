import { rmSync } from "node:fs";

import { CoreSessions, type CoreSession } from "@sigo/environment/server";
import {
  decodeDownstreamRecord,
  encodeTerminalRecords,
  MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
  TERMINAL_RECORDS_CONTENT_TYPE,
  TERMINAL_RECORDS_PATH,
  TERMINAL_RECORDS_PROTOCOL,
  TerminalRecordReader,
  type DownstreamRecord,
  type UpstreamRecord,
} from "@sigo/terminals/contract";
import { TerminalControl } from "@sigo/terminals/server";
import { afterEach, expect, test } from "vitest";

import { TerminalDataChannels } from "../src/terminal-data-channel.ts";
import type { OpenImageLanding } from "../src/terminal-data-images.ts";
import { TERMINAL_RECORDS_STREAM_ROUTE } from "../src/terminal-records-socket.ts";
import type { WorkbenchAccess } from "../src/workbench.ts";

// Transport-agnostic layer of Terminal data channels (SIGO-284, ADR-0028): one channel hosts multiple terminals, authorizes via Access, and closes immediately on revocation.
// Core uses a protocol stub (byte-for-byte controllable terminal bytes); Trusted devices use real Access (temp state directory, real signed tickets and proofs).
// Real core and WebSocket transport tests live in tooling/tests/terminal-data-channel.spec.ts.

const ENVIRONMENT = "env-1";
const reference = (address: string) => ({ environmentId: ENVIRONMENT, coreId: "core-1", address });

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function unused(): never {
  throw new Error("这个测试用不到。");
}

/** Image landing stub: records each chunk and finish; `hold` pauses the first chunk (simulating slow core disk write) with a fixed path. */
function fakeLanding(path = "/tmp/core 终端/sigo-clipboard.png") {
  const events: string[] = [];
  let release: (() => void) | undefined;
  let holding = false;
  const open: OpenImageLanding = async (route, name, total) => {
    events.push(`open ${route.address} pid${route.pid} ${name} ${total}`);
    return {
      async chunk(offset, data) {
        if (holding) await new Promise<void>((resolve) => (release = resolve));
        holding = false;
        events.push(`chunk ${offset}+${data.length}`);
      },
      async finish() {
        events.push("finish");
        return { path };
      },
      close: () => events.push("close"),
    };
  };
  return {
    events,
    open,
    hold: () => (holding = true),
    release: () => release?.(),
  };
}

/** Core stub: two running terminals t1 and t2, each emitting size first then bytes from `outputs`; records written commands after takeover. */
const DIAGNOSTIC_WRITE_TIME = 1770000000000.5;

function fakeCore(
  outputs: Record<string, Uint8Array[]>,
  openImageLanding?: OpenImageLanding,
  /** When given, observe streams for these terminals end after sending bytes, and `terminal.get` returns this state (stream dropped while live vs terminal exited). */
  streamEnds?: Record<string, "live" | "finished">,
  /** When given, awaited between chunks (simulating incremental reads from the core socket, one event-loop turn per chunk). */
  between?: () => Promise<void>,
  /** When true, input bytes written after takeover are echoed back verbatim as that terminal's output. */
  echoes = false,
) {
  /** Open core channels per address: echoes reach every channel of the terminal, like core's fan-out. */
  const listeners = new Map<string, Set<{ queue: Uint8Array[]; wake?: () => void }>>();
  const echo = (address: string, data: Uint8Array) => {
    for (const listener of listeners.get(address) ?? []) listener.queue.push(data);
    // Echo returns two event-loop turns later (real core goes through PTY and program), not in the same batch as this input's receipt.
    setImmediate(() =>
      setImmediate(() => {
        for (const listener of listeners.get(address) ?? []) listener.wake?.();
      }),
    );
  };
  async function* live(address: string, signal: AbortSignal) {
    const listener: { queue: Uint8Array[]; wake?: () => void } = { queue: [] };
    const set = listeners.get(address) ?? new Set();
    listeners.set(address, set);
    set.add(listener);
    const aborted = new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    try {
      while (!signal.aborted) {
        for (const data of listener.queue.splice(0)) yield { kind: "data" as const, data };
        await Promise.race([aborted, new Promise<void>((resolve) => (listener.wake = resolve))]);
      }
    } finally {
      set.delete(listener);
    }
  }
  /** Hold core's openActive per address (simulating 230-280 ms takeover on real core); `release` unblocks it. */
  const held = new Map<string, Promise<void>>();
  const releases = new Map<string, () => void>();
  const written: { address: string; command: string }[] = [];
  const released: string[] = [];
  /** History line count requested per observe call (undefined if not requested). */
  const history: { address: string; lines: number | undefined }[] = [];
  const core: CoreSession = {
    coreId: "core-1",
    name: "core",
    directory: {
      terminals: Object.keys(outputs).map((address) => ({ address, state: "live" })),
    },
    async *observe(address, signal, onRoute, options) {
      history.push({ address, lines: options?.history });
      try {
        onRoute?.({ socket: "/core.sock", coreId: "core-1", address, pid: 41, createdMs: 7 });
        yield { kind: "resize", cols: 80, rows: 24 };
        for (const data of outputs[address] ?? []) {
          yield { kind: "data", data };
          await between?.();
        }
        if (streamEnds?.[address]) return;
        yield* live(address, signal);
      } finally {
        released.push(address);
      }
    },
    async openActive(address, grid, signal) {
      await held.get(address);
      written.push({ address, command: `resize ${grid.cols}x${grid.rows}` });
      return {
        send(command) {
          if (echoes && command.kind === "data") echo(address, command.data);
          written.push({
            address,
            command:
              command.kind === "data" || command.kind === "automatic"
                ? `${command.kind} ${Buffer.from(command.data).toString("hex")}`
                : command.kind === "facts"
                  ? `facts ${command.cell.join("x")}`
                  : `resize ${command.cols}x${command.rows}`,
          });
          if (command.kind === "data") command.onWritten?.(DIAGNOSTIC_WRITE_TIME);
          return true;
        },
        events: live(address, signal),
      };
    },
    readDirectory: unused,
    documents: unused,
    terminal: streamEnds
      ? async (address) => ({ address, state: streamEnds[address] ?? "finished" })
      : unused,
    exec: unused,
    run: unused,
    kill: unused,
    label: unused,
    screen: unused,
    input: unused,
  };
  class OneCore extends CoreSessions {
    override async find(coreId: string) {
      return coreId === core.coreId ? core : undefined;
    }
  }
  const coreSessions = new OneCore([]);
  const terminalControl = new TerminalControl(coreSessions, ENVIRONMENT);
  return {
    written,
    released,
    history,
    echo,
    hold(address: string) {
      held.set(address, new Promise((resolve) => releases.set(address, resolve)));
    },
    release: (address: string) => releases.get(address)?.(),
    channels: new TerminalDataChannels({
      terminalControl,
      ...(openImageLanding && { openImageLanding }),
    }),
  };
}

/** Local owner access (`owner:<session>`); `end()` simulates session expiry. */
function ownerAccess(): WorkbenchAccess & { end(): void } {
  const lifetime = new AbortController();
  return {
    controlScopeId: "owner:session-1",
    holder: () => ({ kind: "computer" }),
    active: () => !lifetime.signal.aborted,
    mayControl: () => !lifetime.signal.aborted,
    authorize: () => undefined,
    watch(controller) {
      const abort = () => controller.abort();
      lifetime.signal.addEventListener("abort", abort, { once: true });
      return () => lifetime.signal.removeEventListener("abort", abort);
    },
    end: () => lifetime.abort(),
  };
}

/** Channel peer: collects downstream records and records the close reason. */
function peer() {
  const reader = new TerminalRecordReader(decodeDownstreamRecord);
  const records: DownstreamRecord[] = [];
  const ended: string[] = [];
  let resolveClosed: (reason: string) => void = () => undefined;
  const closed = new Promise<string>((resolve) => (resolveClosed = resolve));
  return {
    records,
    ended,
    /** Resolves with the close reason when the channel closes; waits on the event without advancing a (possibly fake) clock. */
    closed,
    transport: {
      send(bytes: Uint8Array) {
        records.push(...reader.push(bytes));
        return 0;
      },
      drained: () => Promise.resolve(),
      close(reason: string) {
        ended.push(reason);
        resolveClosed(reason);
      },
    },
    /** Terminal bytes received by a mount (concatenated, hex). */
    output(mountId: number) {
      return Buffer.concat(
        records.flatMap((record) =>
          record.kind === "output" && record.mountId === mountId ? [record.data] : [],
        ),
      ).toString("hex");
    },
  };
}

const send = (channel: { receive(bytes: Uint8Array): void }, ...records: UpstreamRecord[]) =>
  channel.receive(encodeTerminalRecords(records));

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQrXj9HwAElgJ4oi6TDwAAAABJRU5ErkJggg==",
  "base64",
);

/** Mount t1 and take control, returning channel and new epoch. */
async function takenMount(open: OpenImageLanding) {
  const core = fakeCore({ t1: [] }, open);
  const client = peer();
  const channel = core.channels.open(ownerAccess(), client.transport);
  send(channel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
  await expect.poll(() => client.records.some((record) => record.kind === "control")).toBe(true);
  send(channel, { kind: "take", mountId: 1, takeId: 1, cols: 80, rows: 24 });
  await expect
    .poll(() => client.records.find((record) => record.kind === "control" && record.takeId === 1))
    .toMatchObject({ take: "taken" });
  const taken = client.records.find((record) => record.kind === "control" && record.takeId === 1);
  if (taken?.kind !== "control") throw new Error("没有接管回执。");
  return { ...core, client, channel, epoch: taken.epoch };
}

/** Split an image into two image records (first chunk 40 bytes). */
function imageRecords(epoch: number, bytes: Buffer, seq = 1, bracketed = true): UpstreamRecord[] {
  const base = { kind: "image", mountId: 1, pasteId: 3, epoch, imageType: "image/png" } as const;
  return [
    {
      ...base,
      seq,
      total: bytes.length,
      offset: 0,
      last: false,
      bracketed,
      data: bytes.subarray(0, 40),
    },
    {
      ...base,
      seq: seq + 1,
      total: bytes.length,
      offset: 40,
      last: true,
      bracketed,
      data: bytes.subarray(40),
    },
  ];
}

const receipts = (records: DownstreamRecord[]) =>
  records.flatMap((record) =>
    record.kind === "input_receipt"
      ? [record.result === "accepted" ? record.seq : `${record.seq}:${record.reason}`]
      : [],
  );

const pasteResult = (records: DownstreamRecord[]) =>
  records.flatMap((record) => (record.kind === "paste" ? [record.result] : []));

test("图片粘贴：分片按序交给同一 core 实例落盘，收齐核对格式后按当前代次写一次带括号的引用路径", async () => {
  const landing = fakeLanding();
  const { channel, client, written, epoch } = await takenMount(landing.open);
  send(channel, ...imageRecords(epoch, png));
  await expect.poll(() => pasteResult(client.records)).toEqual(["done"]);
  // Image chunks are acknowledged per chunk like input (review B6).
  expect(receipts(client.records)).toEqual([1, 2]);
  expect(landing.events).toEqual([
    `open t1 pid41 sigo-clipboard.png ${png.length}`,
    "chunk 0+40",
    `chunk 40+${png.length - 40}`,
    "finish",
    "close",
  ]);
  const path = Buffer.from("\x1b[200~'/tmp/core 终端/sigo-clipboard.png'\x1b[201~").toString("hex");
  expect(written.map(({ command }) => command)).toEqual(["resize 80x24", `data ${path}`]);
});

test("图片粘贴：落盘期间收到后续输入就取消，路径不写，后来的按键照常写", async () => {
  const landing = fakeLanding();
  const { channel, client, written, epoch } = await takenMount(landing.open);
  landing.hold();
  send(channel, ...imageRecords(epoch, png));
  await expect.poll(() => landing.events.length).toBe(1);
  send(channel, { kind: "input", mountId: 1, epoch, seq: 7, data: Uint8Array.of(0x78) });
  await expect.poll(() => pasteResult(client.records)).toEqual(["rejected"]);
  landing.release();
  await expect.poll(() => landing.events).toContain("close");
  expect(landing.events).not.toContain("finish");
  expect(written.map(({ command }) => command)).toEqual(["resize 80x24", "data 78"]);
});

test("图片粘贴：客户端取消（paste_cancel）后不写路径；格式不对回 invalid；没有输入权的代次回 rejected", async () => {
  const landing = fakeLanding();
  const { channel, client, written, epoch } = await takenMount(landing.open);
  landing.hold();
  send(channel, ...imageRecords(epoch, png));
  await expect.poll(() => landing.events.length).toBe(1);
  send(channel, { kind: "paste_cancel", mountId: 1, pasteId: 3 });
  await expect.poll(() => pasteResult(client.records)).toEqual(["rejected"]);
  landing.release();

  const broken = Buffer.from(png);
  broken[30] = (broken[30] ?? 0) ^ 0xff;
  send(channel, ...imageRecords(epoch, broken, 3));
  await expect.poll(() => pasteResult(client.records)).toEqual(["rejected", "invalid"]);
  expect(written.map(({ command }) => command)).toEqual(["resize 80x24"]);
});

test("图片分片代次过期或没有输入权：逐片回执被拒并给原因（与输入同一条路），不再借粘贴结果回 rejected", async () => {
  const landing = fakeLanding();
  const { channel, client, written, epoch } = await takenMount(landing.open);
  send(channel, ...imageRecords(epoch + 1, png, 1));
  await expect.poll(() => receipts(client.records)).toEqual(["1:stale_epoch", "2:stale_epoch"]);
  // After rejection, resending the same image from the start (new epoch, new seq) lands and writes the path normally.
  send(channel, ...imageRecords(epoch, png, 3));
  await expect.poll(() => pasteResult(client.records)).toEqual(["done"]);
  expect(receipts(client.records)).toEqual(["1:stale_epoch", "2:stale_epoch", 3, 4]);
  expect(landing.events.filter((event) => event.startsWith("open"))).toHaveLength(1);
  expect(written).toHaveLength(2);
});

test("挂载后立刻接管（早于第一条控制记录）：等控制投影就绪后照常接管并回执，不静默丢掉", async () => {
  const { channels, written } = fakeCore({ t1: [] });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(
    channel,
    { kind: "mount", mountId: 1, visible: true, reference: reference("t1") },
    { kind: "take", mountId: 1, takeId: 1, cols: 90, rows: 30 },
  );
  await expect
    .poll(() => client.records.find((record) => record.kind === "control" && record.takeId === 1))
    .toMatchObject({ take: "taken", owner: "self" });
  expect(written.map(({ command }) => command)).toEqual(["resize 90x30"]);
});

test("挂载失败前到的接管：回 unmounted，不留悬而未决的接管", async () => {
  const { channels } = fakeCore({});
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(
    channel,
    { kind: "mount", mountId: 1, visible: true, reference: reference("missing") },
    { kind: "take", mountId: 1, takeId: 1, cols: 90, rows: 30 },
  );
  // A take arriving when the mount is already gone still replies unmounted (so the client cleans up) and never leaves a pending take without a control reply.
  await expect
    .poll(() => client.records.find((record) => record.kind === "unmounted"))
    .toEqual({ kind: "unmounted", mountId: 1, reason: "terminal_unavailable" });
  expect(client.records.some((record) => record.kind === "control")).toBe(false);
});

test("terminal data channel registers its path, subprotocol, content type, and limit on the generic stream route (SIGO-419)", () => {
  expect(TERMINAL_RECORDS_STREAM_ROUTE).toEqual({
    path: TERMINAL_RECORDS_PATH,
    protocol: TERMINAL_RECORDS_PROTOCOL,
    contentType: TERMINAL_RECORDS_CONTENT_TYPE,
    maxMessageBytes: MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
    unavailableError: "records_unavailable",
  });
});

// ---- Output micro-batching and focused/small-packet priority scheduling (SIGO-323) ----

/** Step-controllable core stub: supports multiple independent observers on the same terminal receiving pushed events. */
