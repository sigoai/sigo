import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Access } from "@sigo/access/server";
import { CoreSessions, type CoreSession } from "@sigo/environment/server";
import { encodeFrame, FRAME_KIND } from "@sigo/hc-rpc";
import {
  decodeDownstreamRecord,
  encodeTerminalRecords,
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
  MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
  TERMINAL_RECORDS_CONTENT_TYPE,
  TERMINAL_RECORDS_PATH,
  TERMINAL_RECORDS_PROTOCOL,
  TERMINAL_RECORDS_VERSION,
  TerminalRecordReader,
  type DownstreamRecord,
  type UpstreamRecord,
} from "@sigo/terminals/contract";
import { TerminalControl } from "@sigo/terminals/server";
import { afterEach, expect, test, vi } from "vitest";

import { channelAccess } from "../src/device-api.ts";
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

test("a reconnect replays only missing bytes without attaching another core observer", async () => {
  const { channels, echo, history } = fakeCore({ t1: [Uint8Array.of(0x41)] });
  const access = ownerAccess();
  const first = peer();
  const channel = channels.open(access, first.transport);
  send(channel, {
    kind: "mount",
    mountId: 1,
    visible: true,
    reference: reference("t1"),
    resume: {},
  });
  await expect.poll(() => first.output(1)).toBe("41");
  const started = first.records.find((record) => record.kind === "resume_started");
  if (!started || started.kind !== "resume_started") throw new Error("Missing stream cursor");
  channel.close();
  try {
    echo("t1", Uint8Array.of(0x42, 0x43));
    const second = peer();
    const reopened = channels.open(access, second.transport);
    send(reopened, {
      kind: "mount",
      mountId: 2,
      visible: true,
      reference: reference("t1"),
      resume: { cursor: { id: started.id, offset: 1 } },
    });
    await expect.poll(() => second.output(2)).toBe("4243");
    expect(second.records).toContainEqual({
      kind: "resume_started",
      mountId: 2,
      id: started.id,
      offset: 1,
      snapshot: false,
    });
    expect(history).toEqual([{ address: "t1", lines: 10_000 }]);
    echo("t1", Uint8Array.of(0x44));
    await expect.poll(() => second.output(2)).toBe("424344");
    reopened.close();
    const unchanged = peer();
    const stillCurrent = channels.open(access, unchanged.transport);
    send(stillCurrent, {
      kind: "mount",
      mountId: 3,
      visible: true,
      reference: reference("t1"),
      resume: { cursor: { id: started.id, offset: 4 } },
    });
    await expect
      .poll(() => unchanged.records)
      .toContainEqual({
        kind: "resume_started",
        mountId: 3,
        id: started.id,
        offset: 4,
        snapshot: false,
      });
    expect(unchanged.output(3)).toBe("");
    stillCurrent.close();
  } finally {
    channels.closeAll("shutdown");
  }
});

test("a fresh channel can replay output without inheriting input authority", async () => {
  const { channels, echo } = fakeCore({ t1: [Uint8Array.of(0x41)] });
  const access = { ...ownerAccess(), outputReplayScope: "device-enrollment" };
  const first = peer();
  const original = channels.open(
    { ...access, controlScopeId: "original-channel" },
    first.transport,
  );
  try {
    send(original, {
      kind: "mount",
      mountId: 1,
      visible: true,
      reference: reference("t1"),
      resume: {},
    });
    await expect.poll(() => first.output(1)).toBe("41");
    const started = first.records.find((record) => record.kind === "resume_started");
    if (!started) throw new Error("Missing stream cursor.");
    original.close();
    echo("t1", Uint8Array.of(0x42));
    const second = peer();
    const replacement = channels.open(
      { ...access, controlScopeId: "replacement-channel" },
      second.transport,
    );
    send(
      replacement,
      {
        kind: "mount",
        mountId: 1,
        visible: true,
        reference: reference("t1"),
        resume: { cursor: { id: started.id, offset: 1 } },
      },
      { kind: "take", mountId: 1, takeId: 1, cols: 80, rows: 24, resume: true },
    );
    await expect.poll(() => second.output(1)).toBe("42");
    expect(second.records).toContainEqual({ ...started, offset: 1, snapshot: false });
    await expect
      .poll(() => second.records.find((record) => record.kind === "control" && record.takeId === 1))
      .toMatchObject({ take: "conflict" });
  } finally {
    channels.closeAll("shutdown");
  }
});

test("an expired output window falls back to a new snapshot and refuses a guarded take", async () => {
  const { channels, echo } = fakeCore({ t1: [Uint8Array.of(0x41)] });
  const access = ownerAccess();
  const first = peer();
  const channel = channels.open(access, first.transport);
  send(channel, {
    kind: "mount",
    mountId: 1,
    visible: true,
    reference: reference("t1"),
    resume: {},
  });
  await expect.poll(() => first.output(1)).toBe("41");
  const started = first.records.find((record) => record.kind === "resume_started");
  if (!started) throw new Error("Missing stream cursor");
  channel.close();
  try {
    // An independent observer confirms the bytes crossed the shared core stream.
    const witness = peer();
    const observing = channels.open(access, witness.transport);
    send(observing, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
    await expect.poll(() => witness.output(1)).toBe("41");
    const flood = new Uint8Array(320 * 1024).fill(0x42);
    echo("t1", flood);
    await expect.poll(() => witness.output(1).length).toBe(2 + flood.length * 2);

    const second = peer();
    const reopened = channels.open(access, second.transport);
    send(
      reopened,
      {
        kind: "mount",
        mountId: 2,
        visible: true,
        reference: reference("t1"),
        resume: { cursor: { id: started.id, offset: 1 } },
      },
      { kind: "take", mountId: 2, takeId: 1, cols: 80, rows: 24, resume: true },
    );
    await expect.poll(() => second.output(2)).toBe("41");
    expect(second.records).toContainEqual({
      kind: "resume_started",
      mountId: 2,
      id: expect.not.stringMatching(started.id),
      offset: 0,
      snapshot: true,
    });
    expect(second.records).toContainEqual(
      expect.objectContaining({ kind: "control", takeId: 1, take: "conflict" }),
    );
  } finally {
    channels.closeAll("shutdown");
  }
});

test("a resumed mount cannot flush old input after another viewer took and released control", async () => {
  const core = fakeCore({ t1: [Uint8Array.of(0x41)] });
  const { channels } = core;
  const access = ownerAccess();
  const first = peer();
  const channel = channels.open(access, first.transport);
  send(channel, {
    kind: "mount",
    mountId: 1,
    visible: true,
    reference: reference("t1"),
    resume: {},
  });
  await expect.poll(() => first.output(1)).toBe("41");
  const started = first.records.find((record) => record.kind === "resume_started");
  if (!started) throw new Error("Missing stream cursor");
  channel.close();
  try {
    const other = peer();
    const competing = channels.open({ ...ownerAccess(), controlScopeId: "other" }, other.transport);
    send(
      competing,
      { kind: "mount", mountId: 1, visible: true, reference: reference("t1") },
      { kind: "take", mountId: 1, takeId: 1, cols: 80, rows: 24 },
    );
    await expect
      .poll(() => other.records)
      .toContainEqual(expect.objectContaining({ kind: "control", takeId: 1, take: "taken" }));
    competing.close();

    const second = peer();
    const reopened = channels.open(access, second.transport);
    send(
      reopened,
      {
        kind: "mount",
        mountId: 2,
        visible: true,
        reference: reference("t1"),
        resume: { cursor: { id: started.id, offset: 1 } },
      },
      { kind: "take", mountId: 2, takeId: 1, cols: 80, rows: 24, resume: true },
    );
    await expect
      .poll(() => second.records)
      .toContainEqual(
        expect.objectContaining({ kind: "resume_started", id: started.id, snapshot: false }),
      );
    await expect
      .poll(() => second.records)
      .toContainEqual(expect.objectContaining({ kind: "control", takeId: 1, take: "conflict" }));
    expect(core.written).toEqual([{ address: "t1", command: "resize 80x24" }]);
  } finally {
    channels.closeAll("shutdown");
  }
});

test("一条通道挂两个终端：各自先 mounted、控制与尺寸，再收到 core 的原始字节，互不串流", async () => {
  const { channels } = fakeCore({
    t1: [Uint8Array.of(0x00, 0xff, 0x1b), Uint8Array.of(0x41)],
    t2: [new TextEncoder().encode("中文")],
  });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(
    channel,
    { kind: "mount", mountId: 1, visible: true, reference: reference("t1") },
    { kind: "mount", mountId: 2, visible: false, reference: reference("t2") },
  );
  await expect
    .poll(() => [client.output(1), client.output(2)])
    .toEqual(["00ff1b41", "e4b8ade69687"]);
  expect(client.records[0]).toEqual({
    kind: "hello",
    version: TERMINAL_RECORDS_VERSION,
    maxRecordBytes: 65600,
  });
  for (const mountId of [1, 2]) {
    const own = client.records.filter(
      (record) => "mountId" in record && record.mountId === mountId,
    );
    expect(own.slice(0, 3)).toEqual([
      { kind: "mounted", mountId },
      expect.objectContaining({ kind: "control", mountId, epoch: 1, owner: "none", takeId: 0 }),
      { kind: "size", mountId, cols: 80, rows: 24 },
    ]);
  }
});

test("挂载重放的历史按本地档位：可见挂载 10000 行，后台挂载 2000 行；只要当前屏幕的挂载（手机）不带历史", async () => {
  const { channels, history } = fakeCore({
    t1: [Uint8Array.of(0x41)],
    t2: [Uint8Array.of(0x42)],
    t3: [Uint8Array.of(0x43)],
  });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(
    channel,
    { kind: "mount", mountId: 1, visible: true, reference: reference("t1") },
    { kind: "mount", mountId: 2, visible: false, reference: reference("t2") },
    { kind: "mount", mountId: 3, visible: true, reference: reference("t3"), screenOnly: true },
  );
  await expect
    .poll(() => [client.output(1), client.output(2), client.output(3)])
    .toEqual(["41", "42", "43"]);
  expect(history).toEqual([
    { address: "t1", lines: 10_000 },
    { address: "t2", lines: 2000 },
    { address: "t3", lines: undefined },
  ]);
});

test("the Host daemon honors the output rate limit while preserving all bytes in order", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    const chunk = (byte: number) => new Uint8Array(1000).fill(byte);
    const { channels } = fakeCore({
      t1: [chunk(0x61), chunk(0x62), chunk(0x63)],
      t2: [chunk(0x64)],
    });
    const client = peer();
    const channel = channels.open(ownerAccess(), client.transport);
    send(
      channel,
      { kind: "budget", bytesPerSecond: 1000 },
      { kind: "mount", mountId: 1, visible: true, reference: reference("t1") },
      { kind: "mount", mountId: 2, visible: false, reference: reference("t2") },
    );
    const delivered = () =>
      client.records.reduce(
        (total, record) => total + (record.kind === "output" ? record.data.length : 0),
        0,
      );
    // Downstream records flush in a batch at the end of this event-loop turn (setImmediate is not controlled by fake timers): advance clock then wait one turn.
    const advance = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      await new Promise((resolve) => setImmediate(resolve));
    };
    await advance(10);
    // First second's budget: 1000 bytes.
    expect(delivered()).toBe(1000);
    await advance(1000);
    expect(delivered()).toBe(2000);
    await advance(2000);
    expect(delivered()).toBe(4000);
    expect(client.output(1)).toBe(
      Buffer.concat([chunk(0x61), chunk(0x62), chunk(0x63)]).toString("hex"),
    );
    expect(client.output(2)).toBe(Buffer.from(chunk(0x64)).toString("hex"));
  } finally {
    vi.useRealTimers();
  }
});

test("下行记录按间隔合批成少数几条传输消息：刷屏时 core 一段段给的字节不逐段过端口（SIGO-296）", async () => {
  // Advance the clock per piece (0.5 ms between pieces) so results do not vary with machine load: under real timers slow machines take longer per turn and batch counts drift.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  try {
    const pieces = Array.from({ length: 50 }, (_, index) => new Uint8Array(4096).fill(index));
    // One event-loop turn between pieces: per-turn batching alone would still send one message per piece.
    const turn = () =>
      new Promise<void>((resolve) =>
        setImmediate(() => {
          vi.advanceTimersByTime(0.5);
          resolve();
        }),
      );
    const { channels } = fakeCore({ t1: pieces }, undefined, undefined, turn);
    const client = peer();
    const messages: number[] = [];
    const channel = channels.open(ownerAccess(), {
      ...client.transport,
      send(bytes: Uint8Array) {
        messages.push(bytes.length);
        return client.transport.send(bytes);
      },
    });
    send(channel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
    // core advances the clock once per piece; spin the event loop until it finishes, then advance past the final batch interval.
    const idle = () => new Promise<void>((resolve) => setImmediate(resolve));
    for (let index = 0; index < 200; index += 1) await idle();
    vi.advanceTimersByTime(2);
    await idle();
    expect(client.output(1)).toBe(Buffer.concat(pieces).toString("hex"));
    // Unbatched sends 54+ messages; with the 1 ms micro-batch window (~2 pieces per batch) and 64 KiB cap it drops to ~30.
    expect(messages.length).toBeLessThanOrEqual(32);
  } finally {
    vi.useRealTimers();
  }
});

test("有输入的终端的回显不等合批间隔：别的终端刷屏的输出在等间隔时，回显本轮末尾就发出（SIGO-296）", async () => {
  // Freeze timers for clock and batch interval (while setImmediate still runs): flood output can only flush upon hitting 64 KB, whereas echo must not wait for it.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  try {
    const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
    const until = async (check: () => boolean) => {
      for (let index = 0; index < 500 && !check(); index += 1) await turn();
      return check();
    };
    const flood = Array.from({ length: 200 }, () => new Uint8Array(100).fill(0x2e));
    const { channels } = fakeCore({ t1: [], t2: flood }, undefined, undefined, turn, true);
    const client = peer();
    const channel = channels.open(ownerAccess(), client.transport);
    send(
      channel,
      { kind: "mount", mountId: 1, visible: true, reference: reference("t1") },
      { kind: "mount", mountId: 2, visible: true, reference: reference("t2") },
    );
    expect(await until(() => client.records.some((record) => record.kind === "control"))).toBe(
      true,
    );
    send(channel, { kind: "take", mountId: 1, takeId: 1, cols: 80, rows: 24 });
    const taken = () =>
      client.records.find((record) => record.kind === "control" && record.takeId === 1);
    expect(await until(() => taken() !== undefined)).toBe(true);
    const record = taken();
    if (record?.kind !== "control") throw new Error("没有接管回执。");
    send(channel, {
      kind: "input",
      mountId: 1,
      epoch: record.epoch,
      seq: 1,
      data: Uint8Array.of(0x61),
    });
    expect(await until(() => client.output(1) === "61")).toBe(true);
    // Flood output is still buffered (< 64 KB while interval timer is frozen), proving echo did not wait behind it.
    expect(client.output(2).length).toBeLessThan(flood.length * 200);
  } finally {
    vi.useRealTimers();
  }
});

test("合批不越过结束：通道结束前攒着的记录先发出，end 记录在最后", async () => {
  const { channels } = fakeCore({ t1: [Uint8Array.of(0x41)] });
  const client = peer();
  const access = ownerAccess();
  const channel = channels.open(access, client.transport);
  send(channel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
  await expect.poll(() => client.output(1)).toBe("41");
  send(channel, { kind: "unmount", mountId: 1 });
  // Unmount runs in the mount queue microtask, queuing its reply in the current batch; the channel ends before the current turn finishes.
  for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
  access.end();
  expect(client.records.slice(-2)).toEqual([
    { kind: "unmounted", mountId: 1, reason: "unmounted" },
    { kind: "end", reason: client.ended[0] },
  ]);
});

test("没有声明流量上限（本机）：输出照常立即转发", async () => {
  const big = new Uint8Array(3 * 1024 * 1024).fill(0x41);
  const { channels } = fakeCore({ t1: [big] });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(channel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
  await expect.poll(() => client.output(1).length).toBe(big.length * 2);
});

test("接管+RESIZE 一条记录：回执带 takeId 与新代次，之后的输入按顺序写进 core；旧代次的输入不写", async () => {
  const { channels, written } = fakeCore({ t1: [] });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(channel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
  await expect.poll(() => client.records.some((record) => record.kind === "control")).toBe(true);
  send(channel, { kind: "take", mountId: 1, takeId: 7, cols: 100, rows: 30 });
  await expect
    .poll(() => client.records.find((record) => record.kind === "control" && record.takeId === 7))
    .toMatchObject({ take: "taken", owner: "self" });
  const taken = client.records.find((record) => record.kind === "control" && record.takeId === 7);
  if (taken?.kind !== "control") throw new Error("没有接管回执。");
  expect(taken.epoch).toBeGreaterThan(1);
  send(
    channel,
    { kind: "input", mountId: 1, epoch: taken.epoch, seq: 1, data: Uint8Array.of(0x61) },
    { kind: "input", mountId: 1, epoch: 1, seq: 2, data: Uint8Array.of(0x78) },
    { kind: "input", mountId: 1, epoch: taken.epoch, seq: 3, data: Uint8Array.of(0x62, 0x0d) },
    { kind: "resize", mountId: 1, epoch: taken.epoch, cols: 90, rows: 20 },
  );
  await expect
    .poll(() => written.map(({ command }) => command))
    .toEqual(["resize 100x30", "data 61", "data 620d", "resize 90x20"]);
  // Every input has a receipt (SIGO-300): the stale-epoch one is rejected with a reason instead of resending control state and making the client guess.
  expect(client.records.filter((record) => record.kind === "input_receipt")).toEqual([
    { kind: "input_receipt", mountId: 1, seq: 1, result: "accepted" },
    { kind: "input_receipt", mountId: 1, seq: 2, result: "rejected", reason: "stale_epoch" },
    { kind: "input_receipt", mountId: 1, seq: 3, result: "accepted" },
  ]);
});

test("输入回执：没接管时 not_held，挂载已卸载时 unmounted；被拒的输入不再重发控制状态", async () => {
  const { channels, written } = fakeCore({ t1: [] });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(channel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
  await expect.poll(() => client.records.some((record) => record.kind === "control")).toBe(true);
  const controls = () => client.records.filter((record) => record.kind === "control").length;
  const before = controls();
  send(channel, { kind: "input", mountId: 1, epoch: 1, seq: 4, data: Uint8Array.of(0x61) });
  await expect
    .poll(() => client.records.at(-1))
    .toEqual({ kind: "input_receipt", mountId: 1, seq: 4, result: "rejected", reason: "not_held" });
  send(
    channel,
    { kind: "unmount", mountId: 1 },
    { kind: "input", mountId: 1, epoch: 1, seq: 5, data: Uint8Array.of(0x62) },
  );
  await expect
    .poll(() =>
      client.records.find((record) => record.kind === "input_receipt" && record.seq === 5),
    )
    .toEqual({
      kind: "input_receipt",
      mountId: 1,
      seq: 5,
      result: "rejected",
      reason: "unmounted",
    });
  expect(controls()).toBe(before);
  expect(written).toEqual([]);
});

test("接管按挂载各自排队：一个终端等 core 接管时，别的终端的接管、尺寸与输入不被挡住；同一终端仍按顺序", async () => {
  const { channels, written, hold, release } = fakeCore({ t1: [], t2: [] });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(
    channel,
    { kind: "mount", mountId: 1, visible: true, reference: reference("t1") },
    { kind: "mount", mountId: 2, visible: true, reference: reference("t2") },
  );
  await expect
    .poll(() => client.records.filter((record) => record.kind === "control").length)
    .toBe(2);
  hold("t1");
  send(
    channel,
    { kind: "take", mountId: 1, takeId: 1, cols: 100, rows: 30 },
    { kind: "input", mountId: 1, epoch: 2, seq: 4, data: Uint8Array.of(0x61) },
    { kind: "take", mountId: 2, takeId: 1, cols: 50, rows: 30 },
  );
  // t1's takeover is still blocked in core while t2's takeover has already acknowledged.
  await expect
    .poll(() =>
      client.records.find(
        (record) => record.kind === "control" && record.mountId === 2 && record.takeId === 1,
      ),
    )
    .toMatchObject({ take: "taken", owner: "self" });
  expect(
    client.records.some(
      (record) => record.kind === "control" && record.mountId === 1 && record.takeId === 1,
    ),
  ).toBe(false);
  const taken2 = client.records.find(
    (record) => record.kind === "control" && record.mountId === 2 && record.takeId === 1,
  );
  if (taken2?.kind !== "control") throw new Error("没有 t2 的接管回执。");
  send(channel, {
    kind: "input",
    mountId: 2,
    epoch: taken2.epoch,
    seq: 5,
    data: Uint8Array.of(0x62),
  });
  await expect
    .poll(() => written.map(({ address, command }) => `${address} ${command}`))
    .toEqual(["t2 resize 50x30", "t2 data 62"]);
  // Unblock t1: its input is written right after its own takeover completes.
  release("t1");
  await expect
    .poll(() => written.map(({ address, command }) => `${address} ${command}`))
    .toEqual(["t2 resize 50x30", "t2 data 62", "t1 resize 100x30", "t1 data 61"]);
});

test("本机持有的终端转到后台（ADR-0016 修订）：输入挂起，PTY 仍按这台设备的窗格尺寸 resize；别人接管后不再跟", async () => {
  const { channels, written } = fakeCore({ t1: [] });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(channel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
  await expect.poll(() => client.records.some((record) => record.kind === "control")).toBe(true);
  send(channel, { kind: "take", mountId: 1, takeId: 1, cols: 100, rows: 30 });
  await expect
    .poll(() => client.records.some((record) => record.kind === "control" && record.takeId === 1))
    .toBe(true);
  // Tab moves to background: control state becomes unholdable for input (suspended), and generation advances.
  send(channel, { kind: "visibility", mountId: 1, visible: false });
  await expect.poll(() => client.records.at(-1)).toMatchObject({ kind: "control", owner: "none" });
  const hidden = client.records.at(-1);
  if (hidden?.kind !== "control") throw new Error("没有挂起后的控制状态。");
  send(
    channel,
    { kind: "resize", mountId: 1, epoch: hidden.epoch, cols: 90, rows: 20 },
    { kind: "input", mountId: 1, epoch: hidden.epoch, seq: 6, data: Uint8Array.of(0x61) },
  );
  // Size writes to core, input does not (background does not count as attention).
  await expect
    .poll(() => written.map(({ command }) => command))
    .toEqual(["resize 100x30", "resize 90x20"]);

  // Once another device takes control, background resizes no longer write.
  const other = peer();
  const otherChannel = channels.open(
    { ...ownerAccess(), controlScopeId: "owner:session-2" },
    other.transport,
  );
  send(otherChannel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
  await expect.poll(() => other.records.some((record) => record.kind === "control")).toBe(true);
  send(otherChannel, { kind: "take", mountId: 1, takeId: 1, cols: 70, rows: 10 });
  await expect
    .poll(() => written.map(({ command }) => command))
    .toEqual(["resize 100x30", "resize 90x20", "resize 70x10"]);
  send(channel, { kind: "resize", mountId: 1, epoch: hidden.epoch, cols: 60, rows: 9 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(written.map(({ command }) => command)).toEqual([
    "resize 100x30",
    "resize 90x20",
    "resize 70x10",
  ]);
});

test("后台挂载的接管是预定尺寸（SIGO-299）：PTY 按本设备尺寸 resize、租约挂起不收输入；变为可见再接管同尺寸即持有，不再 resize", async () => {
  const { channels, written } = fakeCore({ t1: [] });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(channel, { kind: "mount", mountId: 1, visible: false, reference: reference("t1") });
  await expect.poll(() => client.records.some((record) => record.kind === "control")).toBe(true);
  send(channel, { kind: "take", mountId: 1, takeId: 1, cols: 100, rows: 30 });
  await expect
    .poll(() => client.records.find((record) => record.kind === "control" && record.takeId === 1))
    .toMatchObject({ take: "taken", owner: "none" });
  const presized = client.records.find(
    (record) => record.kind === "control" && record.takeId === 1,
  );
  if (presized?.kind !== "control") throw new Error("没有预定尺寸的回执。");
  // Background does not count as attention: input is not written; subsequent pane resizes still write (suspended local lease).
  send(
    channel,
    { kind: "input", mountId: 1, epoch: presized.epoch, seq: 1, data: Uint8Array.of(0x61) },
    { kind: "resize", mountId: 1, epoch: presized.epoch, cols: 90, rows: 30 },
  );
  await expect
    .poll(() => written.map(({ command }) => command))
    .toEqual(["resize 100x30", "resize 90x30"]);
  // Open it: becomes visible then takes control, holding input while PTY already matches this size.
  send(
    channel,
    { kind: "visibility", mountId: 1, visible: true },
    { kind: "take", mountId: 1, takeId: 2, cols: 90, rows: 30 },
  );
  await expect
    .poll(() => client.records.find((record) => record.kind === "control" && record.takeId === 2))
    .toMatchObject({ take: "taken", owner: "self" });
  const taken = client.records.find((record) => record.kind === "control" && record.takeId === 2);
  if (taken?.kind !== "control") throw new Error("没有接管回执。");
  send(channel, {
    kind: "input",
    mountId: 1,
    epoch: taken.epoch,
    seq: 2,
    data: Uint8Array.of(0x62),
  });
  await expect
    .poll(() => written.map(({ command }) => command))
    .toEqual(["resize 100x30", "resize 90x30", "resize 90x30", "data 62"]);
  // Input on the suspended lease is rejected (not_held, so client can retake and resend); input after visible takeover is written (SIGO-300).
  await expect
    .poll(() => client.records.filter((record) => record.kind === "input_receipt"))
    .toEqual([
      { kind: "input_receipt", mountId: 1, seq: 1, result: "rejected", reason: "not_held" },
      { kind: "input_receipt", mountId: 1, seq: 2, result: "accepted" },
    ]);
});

test("后台预定尺寸不抢别的设备持有的终端（SIGO-299）：回 conflict，PTY 尺寸与持有方不变", async () => {
  const { channels, written } = fakeCore({ t1: [] });
  const holder = peer();
  const holderChannel = channels.open(
    { ...ownerAccess(), controlScopeId: "owner:session-2" },
    holder.transport,
  );
  send(holderChannel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
  await expect.poll(() => holder.records.some((record) => record.kind === "control")).toBe(true);
  send(holderChannel, { kind: "take", mountId: 1, takeId: 1, cols: 70, rows: 10 });
  await expect
    .poll(() => holder.records.find((record) => record.kind === "control" && record.takeId === 1))
    .toMatchObject({ take: "taken", owner: "self" });

  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(channel, { kind: "mount", mountId: 1, visible: false, reference: reference("t1") });
  await expect.poll(() => client.records.some((record) => record.kind === "control")).toBe(true);
  send(channel, { kind: "take", mountId: 1, takeId: 1, cols: 100, rows: 30 });
  await expect
    .poll(() => client.records.find((record) => record.kind === "control" && record.takeId === 1))
    .toMatchObject({ take: "conflict", owner: "other" });
  // Even when the holder moves to background (lease suspended), do not steal: its size remains active.
  send(holderChannel, { kind: "visibility", mountId: 1, visible: false });
  await expect.poll(() => holder.records.at(-1)).toMatchObject({ owner: "none" });
  send(channel, { kind: "take", mountId: 1, takeId: 2, cols: 100, rows: 30 });
  await expect
    .poll(() => client.records.find((record) => record.kind === "control" && record.takeId === 2))
    .toMatchObject({ take: "conflict" });
  expect(written.map(({ command }) => command)).toEqual(["resize 70x10"]);
  expect(holder.records.at(-1)).toMatchObject({ owner: "none" });
});

const KITTY_OK = new TextEncoder().encode("\x1b_Gi=31;OK\x1b\\");
const kittyHex = Buffer.from(KITTY_OK).toString("hex");

/** Latest control record answering `takeId` for one mount. */
function takeReply(records: DownstreamRecord[], takeId: number) {
  const record = records.findLast((item) => item.kind === "control" && item.takeId === takeId);
  if (record?.kind !== "control") throw new Error(`No reply for take ${takeId}.`);
  return record;
}

test("query replies (SIGO-353): observers are rejected and write nothing; the holder's reply goes to core as automatic input; cell pixels reach core as FACTS on take and on change", async () => {
  const { channels, written } = fakeCore({ t1: [] });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(
    channel,
    { kind: "mount", mountId: 1, visible: true, reference: reference("t1") },
    { kind: "cell", mountId: 1, width: 18, height: 36 },
  );
  await expect.poll(() => client.records.some((record) => record.kind === "control")).toBe(true);
  const observing = client.records.find((record) => record.kind === "control");
  if (observing?.kind !== "control") throw new Error("No control record.");
  // Observer: no lease, so the reply is refused and core sees no write (cell pixels wait for a lease).
  send(channel, { kind: "reply", mountId: 1, epoch: observing.epoch, seq: 1, data: KITTY_OK });
  await expect
    .poll(() => client.records.filter((record) => record.kind === "input_receipt"))
    .toEqual([
      { kind: "input_receipt", mountId: 1, seq: 1, result: "rejected", reason: "not_held" },
    ]);
  expect(written).toEqual([]);

  send(channel, { kind: "take", mountId: 1, takeId: 1, cols: 80, rows: 24 });
  await expect.poll(() => takeReply(client.records, 1).take).toBe("taken");
  const { epoch } = takeReply(client.records, 1);
  send(
    channel,
    { kind: "reply", mountId: 1, epoch, seq: 2, data: KITTY_OK },
    { kind: "cell", mountId: 1, width: 20, height: 40 },
  );
  await expect
    .poll(() => written.map(({ command }) => command))
    .toEqual(["resize 80x24", "facts 18x36", `automatic ${kittyHex}`, "facts 20x40"]);
  expect(client.records.findLast((record) => record.kind === "input_receipt")).toEqual({
    kind: "input_receipt",
    mountId: 1,
    seq: 2,
    result: "accepted",
  });
});

test("query replies (SIGO-353): a background presize lease reports cell pixels but never answers; a late reply for an ended mount gets one receipt", async () => {
  const { channels, written } = fakeCore({ t1: [] });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(
    channel,
    { kind: "mount", mountId: 1, visible: false, reference: reference("t1") },
    { kind: "cell", mountId: 1, width: 18, height: 36 },
  );
  await expect.poll(() => client.records.some((record) => record.kind === "control")).toBe(true);
  send(channel, { kind: "take", mountId: 1, takeId: 1, cols: 100, rows: 30 });
  await expect.poll(() => takeReply(client.records, 1).take).toBe("taken");
  const { epoch } = takeReply(client.records, 1);
  send(channel, { kind: "reply", mountId: 1, epoch, seq: 1, data: KITTY_OK });
  await expect
    .poll(() => client.records.filter((record) => record.kind === "input_receipt"))
    .toEqual([
      { kind: "input_receipt", mountId: 1, seq: 1, result: "rejected", reason: "not_held" },
    ]);
  expect(written.map(({ command }) => command)).toEqual(["resize 100x30", "facts 18x36"]);

  send(
    channel,
    { kind: "reply", mountId: 9, epoch: 1, seq: 2, data: KITTY_OK },
    { kind: "cell", mountId: 9, width: 18, height: 36 },
  );
  await expect
    .poll(() => client.records.findLast((record) => record.kind === "input_receipt"))
    .toEqual({
      kind: "input_receipt",
      mountId: 9,
      seq: 2,
      result: "rejected",
      reason: "unmounted",
    });
  // The late cell size is ignored silently: one unmounted answer (for the reply), no protocol error.
  expect(
    client.records.filter((record) => record.kind === "unmounted" && record.mountId === 9),
  ).toHaveLength(1);
  expect(client.ended).toEqual([]);
});

test("query replies across a takeover handoff (SIGO-353): the previous holder's in-flight reply is rejected and never written; the new holder's reply is written exactly once", async () => {
  const { channels, written } = fakeCore({ t1: [] });
  const first = peer();
  const firstChannel = channels.open(ownerAccess(), first.transport);
  send(firstChannel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
  await expect.poll(() => first.records.some((record) => record.kind === "control")).toBe(true);
  send(firstChannel, { kind: "take", mountId: 1, takeId: 1, cols: 80, rows: 24 });
  await expect.poll(() => takeReply(first.records, 1).take).toBe("taken");
  const firstEpoch = takeReply(first.records, 1).epoch;
  send(firstChannel, { kind: "reply", mountId: 1, epoch: firstEpoch, seq: 1, data: KITTY_OK });
  await expect
    .poll(() => written.filter(({ command }) => command.startsWith("automatic")))
    .toHaveLength(1);

  const second = peer();
  const secondChannel = channels.open(
    { ...ownerAccess(), controlScopeId: "owner:session-2" },
    second.transport,
  );
  send(secondChannel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
  await expect.poll(() => second.records.some((record) => record.kind === "control")).toBe(true);
  send(secondChannel, { kind: "take", mountId: 1, takeId: 1, cols: 70, rows: 20 });
  await expect.poll(() => takeReply(second.records, 1).take).toBe("taken");
  const secondEpoch = takeReply(second.records, 1).epoch;

  // The first client answered a query it saw before learning of the handoff: its epoch is stale now.
  send(firstChannel, { kind: "reply", mountId: 1, epoch: firstEpoch, seq: 2, data: KITTY_OK });
  send(secondChannel, { kind: "reply", mountId: 1, epoch: secondEpoch, seq: 1, data: KITTY_OK });
  await expect
    .poll(() => first.records.findLast((record) => record.kind === "input_receipt"))
    .toMatchObject({ kind: "input_receipt", mountId: 1, seq: 2, result: "rejected" });
  await expect
    .poll(() => second.records.filter((record) => record.kind === "input_receipt"))
    .toEqual([{ kind: "input_receipt", mountId: 1, seq: 1, result: "accepted" }]);
  expect(written.map(({ command }) => command)).toEqual([
    "resize 80x24",
    `automatic ${kittyHex}`,
    "resize 70x20",
    `automatic ${kittyHex}`,
  ]);
});

test("卸载与断开：卸载放掉该终端的 core 查看流；对端断开放掉全部", async () => {
  const { channels, released } = fakeCore({ t1: [], t2: [] });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(
    channel,
    { kind: "mount", mountId: 1, visible: true, reference: reference("t1") },
    { kind: "mount", mountId: 2, visible: true, reference: reference("t2") },
  );
  await expect.poll(() => client.records.filter(({ kind }) => kind === "size").length).toBe(2);
  send(channel, { kind: "unmount", mountId: 1 });
  await expect.poll(() => released).toEqual(["t1"]);
  await expect
    .poll(() => client.records)
    .toContainEqual({ kind: "unmounted", mountId: 1, reason: "unmounted" });
  channel.close();
  await expect.poll(() => released.toSorted()).toEqual(["t1", "t2"]);
  expect(channels.size).toBe(0);
});

test("不存在的终端：unmounted terminal_unavailable，通道照常", async () => {
  const { channels } = fakeCore({ t1: [Uint8Array.of(0x41)] });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(
    channel,
    { kind: "mount", mountId: 1, visible: true, reference: reference("t9") },
    { kind: "mount", mountId: 2, visible: true, reference: reference("t1") },
  );
  await expect.poll(() => client.output(2)).toBe("41");
  expect(client.records).toContainEqual({
    kind: "unmounted",
    mountId: 1,
    reason: "terminal_unavailable",
  });
  expect(client.ended).toEqual([]);
});

test("core 那头的查看流断了但终端还在：unmounted core_unavailable（可重连）；终端真结束才是 terminal_ended", async () => {
  const { channels } = fakeCore(
    { t1: [Uint8Array.of(0x41)], t2: [Uint8Array.of(0x42)] },
    undefined,
    { t1: "live", t2: "finished" },
  );
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(
    channel,
    { kind: "mount", mountId: 1, visible: true, reference: reference("t1") },
    { kind: "mount", mountId: 2, visible: true, reference: reference("t2") },
  );
  await expect
    .poll(() =>
      client.records
        .filter((record) => record.kind === "unmounted")
        .sort((a, b) => a.mountId - b.mountId),
    )
    .toEqual([
      { kind: "unmounted", mountId: 1, reason: "core_unavailable" },
      { kind: "unmounted", mountId: 2, reason: "terminal_ended" },
    ]);
  expect(client.ended).toEqual([]);
});

test("非法记录：通道以 protocol_error 结束，不跳过继续", async () => {
  const { channels, released } = fakeCore({ t1: [] });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(channel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
  await expect.poll(() => client.records.some(({ kind }) => kind === "size")).toBe(true);
  channel.receive(Uint8Array.of(1, 0, 0, 0, 0x7f));
  expect(client.records.at(-1)).toEqual({ kind: "end", reason: "protocol_error" });
  expect(client.ended).toEqual(["protocol_error"]);
  await expect.poll(() => released).toEqual(["t1"]);
});

test("本机主人会话失效：通道以 session_ended 结束", async () => {
  const { channels } = fakeCore({ t1: [] });
  const client = peer();
  const access = ownerAccess();
  channels.open(access, client.transport);
  access.end();
  await expect.poll(() => client.ended).toEqual(["session_ended"]);
  expect(client.records.at(-1)).toEqual({ kind: "end", reason: "session_ended" });
});

// ---- Trusted device: real Access ----

/** A Trusted device joined via a ticket redeemed on an authenticated channel. */
async function trustedDevice() {
  const root = mkdtempSync(join(tmpdir(), "sigo-data-channel-"));
  roots.push(root);
  const access = new Access(root);
  const key = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const rawKey = key.publicKey.export({ format: "der", type: "spki" }).subarray(-65);
  const { ticket } = access.issueTicket();
  expect(access.redeemChannelTicket({ ticket }, rawKey)).toBe("trusted");
  const deviceId = access.listDevices()[0]?.id;
  if (!deviceId) throw new Error("Missing Trusted device.");
  const lifetime = new AbortController();
  const unwatch = access.watchAccessSession({ deviceId }, lifetime);
  const workbench = channelAccess(
    {
      kind: "channel",
      scope: "fixture-channel",
      deviceId,
      publicKey: rawKey.toString("base64url"),
      lifetime: lifetime.signal,
      active: () => !lifetime.signal.aborted && access.channelDeviceTrust(deviceId) === "trusted",
      deviceName: () => access.channelDeviceName(deviceId),
      outputReplayScope: () => undefined,
      redeemGrant: () => Promise.resolve("invalid_grant"),
      redeemTicket: () => Promise.resolve("invalid_ticket"),
      approvalStatus: () => Promise.resolve({ state: "expired" }),
      cancelPendingApproval: () => Promise.resolve(false),
      disconnect: () => lifetime.abort(),
    },
    { watchCore: () => () => undefined },
  );
  return {
    access,
    deviceId,
    root,
    workbench,
    disconnect: () => lifetime.abort(),
    close() {
      unwatch();
      access.close();
    },
  };
}

test("a Trusted device's Secure channel opens records and revocation ends the channel", async () => {
  const { channels, released } = fakeCore({ t1: [Uint8Array.of(0x41)] });
  const device = await trustedDevice();
  try {
    const { workbench } = device;
    expect(await channels.authorize(workbench, undefined)).toBeUndefined();
    const client = peer();
    const channel = channels.open(workbench, client.transport);
    send(channel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
    await expect.poll(() => client.output(1)).toBe("41");

    device.access.revokeLocalDevice(device.deviceId);
    expect(client.ended).toEqual(["access_revoked"]);
    expect(client.records.at(-1)).toEqual({ kind: "end", reason: "access_revoked" });
    await expect.poll(() => released).toEqual(["t1"]);
    // A revoked channel can no longer open records.
    expect(await channels.authorize(workbench, undefined)).toBe("session_required");
  } finally {
    device.close();
  }
});

test("另一个进程（sigo devices revoke）撤销设备：已开通道靠文件通知以 access_revoked 结束，不靠轮询", async () => {
  const { channels } = fakeCore({ t1: [Uint8Array.of(0x41)] });
  const device = await trustedDevice();
  // CLI opens the same state directory in its own process to revoke; Host daemon's Access does not receive an in-process callback.
  const cli = new Access(device.root);
  // Freeze timers before opening the channel: polling implementations never fire, so only filesystem notifications can close the channel. Avoids wall-clock bounds under load.
  // Wait on the close event after revoke rather than expect.poll (poll advances timers under fake clocks, which would let polling pass).
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
  try {
    const { workbench } = device;
    expect(await channels.authorize(workbench, undefined)).toBeUndefined();
    const client = peer();
    const channel = channels.open(workbench, client.transport);
    send(channel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
    await expect.poll(() => client.output(1)).toBe("41");

    cli.revokeLocalDevice(device.deviceId);
    await expect(client.closed).resolves.toBe("access_revoked");
    expect(client.ended).toEqual(["access_revoked"]);
  } finally {
    vi.useRealTimers();
    cli.close();
    device.close();
  }
});

test("closing a Secure channel ends its records session while preserving device trust", async () => {
  const { channels } = fakeCore({ t1: [] });
  const device = await trustedDevice();
  try {
    const client = peer();
    channels.open(device.workbench, client.transport);
    device.disconnect();
    expect(client.ended).toEqual(["session_ended"]);
    expect(device.access.channelDeviceTrust(device.deviceId)).toBe("trusted");
  } finally {
    device.close();
  }
});

// ---- Image paste (SIGO-288, ADR-0027) ----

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
  });
});

// ---- Output micro-batching and focused/small-packet priority scheduling (SIGO-323) ----

type StreamEvent =
  | { kind: "data"; data: Uint8Array }
  | { kind: "resize"; cols: number; rows: number };

/** Step-controllable core stub: supports multiple independent observers on the same terminal receiving pushed events. */
function pushCore(addresses: readonly string[]) {
  const subscribers = new Map<string, Set<{ queue: StreamEvent[]; wake?: () => void }>>();
  const closed = new Set<string>();
  for (const address of addresses) subscribers.set(address, new Set());

  async function* channel(address: string, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    const group = subscribers.get(address);
    if (!group) return;
    const sub: { queue: StreamEvent[]; wake?: () => void } = { queue: [] };
    group.add(sub);
    try {
      while (!signal.aborted) {
        const next = sub.queue.shift();
        if (next) {
          yield next;
          continue;
        }
        if (closed.has(address)) return;
        await new Promise<void>((resolve) => {
          const onAbort = () => {
            delete sub.wake;
            resolve();
          };
          sub.wake = () => {
            delete sub.wake;
            signal.removeEventListener("abort", onAbort);
            resolve();
          };
          signal.addEventListener("abort", onAbort, { once: true });
        });
      }
    } finally {
      group.delete(sub);
    }
  }

  const core: CoreSession = {
    coreId: "core-1",
    name: "core",
    directory: { terminals: addresses.map((address) => ({ address, state: "live" })) },
    async *observe(address, signal, onRoute) {
      onRoute?.({ socket: "/core.sock", coreId: "core-1", address, pid: 41, createdMs: 7 });
      yield { kind: "resize", cols: 80, rows: 24 };
      yield* channel(address, signal);
    },
    async openActive(address, _grid, signal) {
      // Core fans every push to each open channel of the terminal, active ones included.
      return { send: () => true, events: channel(address, signal) };
    },
    readDirectory: unused,
    documents: unused,
    terminal: async (address) => ({ address, state: closed.has(address) ? "finished" : "live" }),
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
    push(address: string, event: StreamEvent) {
      for (const sub of subscribers.get(address) ?? []) {
        sub.queue.push(event);
        sub.wake?.();
      }
    },
    end(address: string) {
      closed.add(address);
      for (const sub of subscribers.get(address) ?? []) sub.wake?.();
    },
    channels: new TerminalDataChannels({
      terminalControl,
    }),
  };
}

/** Peer with controllable backpressure and packet stats: `setHoldAck(true)` simulates unacked peer, `drain()` drains. */
function meteredPeer() {
  const reader = new TerminalRecordReader(decodeDownstreamRecord);
  const records: DownstreamRecord[] = [];
  const sends: { byteLength: number; records: DownstreamRecord[] }[] = [];
  const ended: string[] = [];
  let pending = 0;
  let holdAck = false;
  const drainWaiters: (() => void)[] = [];
  return {
    records,
    sends,
    ended,
    setHoldAck(next: boolean) {
      holdAck = next;
    },
    drain() {
      pending = 0;
      for (const resolve of drainWaiters.splice(0)) resolve();
    },
    get pending() {
      return pending;
    },
    transport: {
      send(bytes: Uint8Array) {
        const batch = reader.push(bytes);
        records.push(...batch);
        sends.push({ byteLength: bytes.byteLength, records: batch });
        if (holdAck) pending += bytes.byteLength;
        return pending;
      },
      drained() {
        if (pending === 0) return Promise.resolve();
        return new Promise<void>((resolve) => drainWaiters.push(resolve));
      },
      close(reason: string) {
        ended.push(reason);
      },
    },
    output(mountId: number) {
      return Buffer.concat(
        records.flatMap((record) =>
          record.kind === "output" && record.mountId === mountId ? [record.data] : [],
        ),
      ).toString("hex");
    },
  };
}

const flushMicrotasks = async (rounds = 24) => {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve();
};

test("输出微批合包（SIGO-323）：空载小包零额外延迟直发；突发连续小块合并保序；满 64 KiB 立即刷出不等定时器", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    const core = pushCore(["t1"]);
    const client = meteredPeer();
    const outputSends = () =>
      client.sends.filter((batch) => batch.records.some((record) => record.kind === "output"));
    const channel = core.channels.open(ownerAccess(), client.transport);
    send(channel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
    await flushMicrotasks();
    expect(client.records.some((record) => record.kind === "size")).toBe(true);

    // 1. Idle small packet: flushed synchronously without advancing any timer.
    core.push("t1", { kind: "data", data: Uint8Array.of(0x78) });
    await flushMicrotasks();
    expect(client.output(1)).toBe("78");
    expect(outputSends()).toHaveLength(1);

    // 2. Burst of small chunks (multiple arriving in the same ms): merged into one output within the micro-batch window, preserving byte order.
    const sendsBeforeBurst = outputSends().length;
    const burst = [
      Uint8Array.of(0x61, 0x62),
      Uint8Array.of(0x63, 0x64),
      Uint8Array.of(0x65, 0x66),
      Uint8Array.of(0x67, 0x68),
    ];
    for (const part of burst) core.push("t1", { kind: "data", data: part });
    await flushMicrotasks();
    // Not yet flushed before timer expires (proving it entered the micro-batch buffer rather than flushing per packet).
    expect(outputSends()).toHaveLength(sendsBeforeBurst);

    await vi.advanceTimersByTimeAsync(2);
    expect(client.output(1)).toBe("786162636465666768");
    // 4 burst chunks merged into 1 transport.send call and 1 output record.
    const burstSends = outputSends().slice(sendsBeforeBurst);
    expect(burstSends).toHaveLength(1);
    expect(burstSends[0]?.records).toHaveLength(1);

    // 3. Burst reaches 64 KiB threshold: flushes immediately without advancing timer, each output payload <= 64 KiB.
    const sendsBeforeThreshold = outputSends().length;
    const half = new Uint8Array(MAX_TERMINAL_OUTPUT_CHUNK_BYTES / 2).fill(0x31);
    const secondHalf = new Uint8Array(MAX_TERMINAL_OUTPUT_CHUNK_BYTES / 2).fill(0x32);
    core.push("t1", { kind: "data", data: half });
    core.push("t1", { kind: "data", data: secondHalf });
    await flushMicrotasks();
    const thresholdOutputs = outputSends()
      .slice(sendsBeforeThreshold)
      .flatMap((batch) => batch.records)
      .filter((record) => record.kind === "output");
    expect(thresholdOutputs).toHaveLength(1);
    expect(thresholdOutputs[0]?.data.byteLength).toBe(MAX_TERMINAL_OUTPUT_CHUNK_BYTES);
    expect(thresholdOutputs[0]?.data[0]).toBe(0x31);
    expect(thresholdOutputs[0]?.data[MAX_TERMINAL_OUTPUT_CHUNK_BYTES - 1]).toBe(0x32);

    // 4. Another small packet after an idle gap: again flushes immediately without advancing timers.
    await vi.advanceTimersByTimeAsync(20);
    const sendsBeforeIdleAgain = outputSends().length;
    core.push("t1", { kind: "data", data: Uint8Array.of(0x7a) });
    await flushMicrotasks();
    expect(outputSends()).toHaveLength(sendsBeforeIdleAgain + 1);
    expect(client.output(1).endsWith("7a")).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test("刷屏背压下聚焦/小包交互挂载优先出队（SIGO-323）：不被刷屏 drained() 饿死，所有挂载字节完整保序", async () => {
  const core = pushCore(["f1", "f2", "f3", "f4", "focus"]);
  const client = meteredPeer();
  const channel = core.channels.open(ownerAccess(), client.transport);
  send(
    channel,
    { kind: "mount", mountId: 1, visible: true, reference: reference("f1") },
    { kind: "mount", mountId: 2, visible: true, reference: reference("f2") },
    { kind: "mount", mountId: 3, visible: true, reference: reference("f3") },
    { kind: "mount", mountId: 4, visible: true, reference: reference("f4") },
    { kind: "mount", mountId: 5, visible: true, reference: reference("focus") },
  );
  await expect.poll(() => client.records.filter((r) => r.kind === "size").length).toBe(5);

  // Mount 5 takes control and sends input, marking it as the focused interactive mount.
  send(channel, { kind: "take", mountId: 5, takeId: 1, cols: 80, rows: 24 });
  await expect
    .poll(() =>
      client.records.find((r) => r.kind === "control" && r.mountId === 5 && r.takeId === 1),
    )
    .toMatchObject({ take: "taken", owner: "self" });
  const taken = client.records.find(
    (r) => r.kind === "control" && r.mountId === 5 && r.takeId === 1,
  );
  if (taken?.kind !== "control") throw new Error("没有接管回执");
  send(channel, {
    kind: "input",
    mountId: 5,
    epoch: taken.epoch,
    seq: 1,
    data: Uint8Array.of(0x78),
  });
  await expect
    .poll(() => client.records.some((r) => r.kind === "input_receipt" && r.mountId === 5))
    .toBe(true);

  // Enable backpressure: feed 512 KiB to each of the 4 flooding mounts (2 MiB total), quickly hitting normal flood watermark blocking.
  client.setHoldAck(true);
  const floodBlock = (fill: number) => new Uint8Array(64 * 1024).fill(fill);
  for (let round = 0; round < 8; round += 1) {
    core.push("f1", { kind: "data", data: floodBlock(0x41 + round) });
    core.push("f2", { kind: "data", data: floodBlock(0x51 + round) });
    core.push("f3", { kind: "data", data: floodBlock(0x61 + round) });
    core.push("f4", { kind: "data", data: floodBlock(0x71 + round) });
  }
  await expect.poll(() => client.pending).toBeGreaterThan(0);
  // Let the 4 flooding mounts run several microtask rounds, confirming normal flooding stays capped at the low watermark (well below 1 MiB) without filling the pipe.
  await new Promise((resolve) => setTimeout(resolve, 15));
  expect(client.pending).toBeLessThan(512 * 1024);

  // Flooding streams are paused at normal high water and not yet drained; focused mount receives 2 consecutive 1-byte echoes that must cut in immediately without starving behind drained().
  core.push("focus", { kind: "data", data: Uint8Array.of(0x78) });
  await expect.poll(() => client.output(5)).toBe("78");
  send(channel, {
    kind: "input",
    mountId: 5,
    epoch: taken.epoch,
    seq: 2,
    data: Uint8Array.of(0x79),
  });
  core.push("focus", { kind: "data", data: Uint8Array.of(0x79) });
  await expect.poll(() => client.output(5)).toBe("7879");

  // Verify the 4 flooding mounts have not finished sending yet (proving mount 5 cut in instead of waiting for all floods to finish).
  const floodDeliveredWhileHeld = [1, 2, 3, 4].reduce(
    (sum, id) => sum + client.output(id).length / 2,
    0,
  );
  expect(floodDeliveredWhileHeld).toBeLessThan(4 * 8 * 64 * 1024);

  // Release backpressure and verify all remaining bytes from the 4 flooding mounts arrive completely in strict order.
  client.setHoldAck(false);
  client.drain();
  await expect
    .poll(() => [1, 2, 3, 4].map((id) => client.output(id).length / 2))
    .toEqual([512 * 1024, 512 * 1024, 512 * 1024, 512 * 1024]);
  // Verify f1 fill byte order per chunk is intact (first byte 0x41 .. last chunk 0x48).
  const f1Hex = client.output(1);
  expect(f1Hex.slice(0, 2)).toBe("41");
  expect(f1Hex.slice(-2)).toBe("48");
});

test("刷屏与聚焦大输出同时因高水位等待 drained() 时，恢复后聚焦挂载严格优先于刷屏挂载出队（SIGO-323）", async () => {
  const core = pushCore(["flood", "focus"]);
  const client = meteredPeer();
  const channel = core.channels.open(ownerAccess(), client.transport);
  send(
    channel,
    { kind: "mount", mountId: 1, visible: true, reference: reference("flood") },
    { kind: "mount", mountId: 2, visible: true, reference: reference("focus") },
  );
  await expect.poll(() => client.records.filter((r) => r.kind === "size").length).toBe(2);

  // Mark mount 2 as the focused mount first.
  send(channel, { kind: "take", mountId: 2, takeId: 1, cols: 80, rows: 24 });
  await expect
    .poll(() =>
      client.records.find((r) => r.kind === "control" && r.mountId === 2 && r.takeId === 1),
    )
    .toMatchObject({ take: "taken", owner: "self" });

  // Push pending past the 1 MiB high watermark so large outputs on both sides pause waiting for drained().
  client.setHoldAck(true);
  for (let i = 0; i < 20; i += 1)
    core.push("focus", { kind: "data", data: new Uint8Array(64 * 1024).fill(0x61) });
  await expect.poll(() => client.pending).toBeGreaterThanOrEqual(1024 * 1024);

  // Both sides enqueue new chunks while waiting on backpressure (flood enqueues first, focus second, but > 4 KiB also waits for drained).
  core.push("flood", { kind: "data", data: new Uint8Array(64 * 1024).fill(0x42) });
  core.push("focus", { kind: "data", data: new Uint8Array(16 * 1024).fill(0x63) });
  await new Promise((resolve) => setTimeout(resolve, 15));

  const recordsBeforeDrain = client.records.length;
  client.setHoldAck(false);
  client.drain();
  await expect.poll(() => client.output(1).length / 2).toBe(64 * 1024);

  // First batch of outputs emitted after drain recovery must serve the focused mount (mountId=2) before the flooding mount (mountId=1).
  const afterDrainOutputs = client.records
    .slice(recordsBeforeDrain)
    .filter((record) => record.kind === "output");
  expect(afterDrainOutputs[0]?.mountId).toBe(2);
  expect(afterDrainOutputs.some((record) => record.mountId === 1)).toBe(true);
});

test("同一底层终端同时存在聚焦挂载与后台挂载时，后台挂载不触发竞争节拍以免反压 core（SIGO-323）", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    const core = pushCore(["t1"]);
    const client = meteredPeer();
    const channel = core.channels.open(ownerAccess(), client.transport);
    send(
      channel,
      { kind: "mount", mountId: 1, visible: true, reference: reference("t1") },
      { kind: "mount", mountId: 2, visible: false, reference: reference("t1") },
    );
    await flushMicrotasks();
    send(channel, { kind: "take", mountId: 1, takeId: 1, cols: 80, rows: 24 });
    await flushMicrotasks();
    // Background mount receives 4 x 64 KiB back-to-back: since it shares underlying terminal t1 with the focused mount, it skips contention ticks and flushes all without advancing timers.
    const block = new Uint8Array(MAX_TERMINAL_OUTPUT_CHUNK_BYTES).fill(0x58);
    for (let i = 0; i < 4; i += 1) core.push("t1", { kind: "data", data: block });
    await flushMicrotasks(64);
    expect(client.output(1).length / 2).toBe(4 * MAX_TERMINAL_OUTPUT_CHUNK_BYTES);
    expect(client.output(2).length / 2).toBe(4 * MAX_TERMINAL_OUTPUT_CHUNK_BYTES);
  } finally {
    vi.useRealTimers();
  }
});

test("控制记录与生命周期保序（SIGO-323）：size 前先刷出缓冲；unmount 丢弃未发缓冲；close/end 清定时器不再发送", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    const core = pushCore(["t1", "t2"]);
    const client = meteredPeer();
    const channel = core.channels.open(ownerAccess(), client.transport);
    send(
      channel,
      { kind: "mount", mountId: 1, visible: true, reference: reference("t1") },
      { kind: "mount", mountId: 2, visible: true, reference: reference("t2") },
    );
    await vi.waitFor(() =>
      expect(client.records.filter((record) => record.kind === "size")).toHaveLength(2),
    );

    // 1. t1 sends an initial packet to enter burst state, then a buffered small packet, followed immediately by resize: buffered output must arrive before size.
    core.push("t1", { kind: "data", data: Uint8Array.of(0x41) });
    await vi.waitFor(() => expect(client.output(1)).toBe("41"));
    core.push("t1", { kind: "data", data: Uint8Array.of(0x42) });
    core.push("t1", { kind: "resize", cols: 100, rows: 30 });
    await vi.waitFor(() =>
      expect(
        client.records.some(
          (record) => record.kind === "size" && record.mountId === 1 && record.cols === 100,
        ),
      ).toBe(true),
    );
    const t1Records = client.records.filter(
      (record) => (record.kind === "output" || record.kind === "size") && record.mountId === 1,
    );
    const lastSizeIdx = t1Records.findIndex(
      (record) => record.kind === "size" && record.cols === 100,
    );
    const outputsBeforeResize = Buffer.concat(
      t1Records
        .slice(0, lastSizeIdx)
        .flatMap((record) => (record.kind === "output" ? [record.data] : [])),
    ).toString("hex");
    expect(outputsBeforeResize).toBe("4142");

    // 2. Client sends unmount right after t2 enters burst buffering: replies unmounted immediately, and stale output is never flushed when micro-batch expires.
    core.push("t2", { kind: "data", data: Uint8Array.of(0x51) });
    await vi.waitFor(() => expect(client.output(2)).toBe("51"));
    core.push("t2", { kind: "data", data: Uint8Array.of(0x52) });
    await Promise.resolve();
    await Promise.resolve();
    send(channel, { kind: "unmount", mountId: 2 });
    await vi.waitFor(() =>
      expect(client.records).toContainEqual({
        kind: "unmounted",
        mountId: 2,
        reason: "unmounted",
      }),
    );
    await vi.advanceTimersByTimeAsync(10);
    const t2UnmountedIdx = client.records.findIndex(
      (record) => record.kind === "unmounted" && record.mountId === 2,
    );
    const t2OutputAfterUnmount = client.records
      .slice(t2UnmountedIdx + 1)
      .some((record) => record.kind === "output" && record.mountId === 2);
    expect(t2OutputAfterUnmount).toBe(false);

    // 3. Call close() directly after t1 re-enters burst buffering: timers are cleared, and advancing time never invokes transport.send again.
    core.push("t1", { kind: "data", data: Uint8Array.of(0x43) });
    await vi.waitFor(() => expect(client.output(1)).toBe("414243"));
    core.push("t1", { kind: "data", data: Uint8Array.of(0x44) });
    await Promise.resolve();
    await Promise.resolve();
    const sendsBeforeClose = client.sends.length;
    channel.close();
    await vi.advanceTimersByTimeAsync(10);
    expect(client.sends.length).toBe(sendsBeforeClose);
  } finally {
    vi.useRealTimers();
  }
});

test.each([false, true])(
  "only opted-in local human input gets a core write timestamp (Relay: %s)",
  async (relay) => {
    const { channels, written } = fakeCore({ t1: [] });
    const client = peer();
    const access = ownerAccess();
    const channel = channels.open({ ...access, relay }, client.transport);
    try {
      send(channel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
      await expect
        .poll(() => client.records.some((record) => record.kind === "control"))
        .toBe(true);
      send(channel, { kind: "take", mountId: 1, takeId: 1, cols: 80, rows: 24 });
      const taken = () =>
        client.records.find((record) => record.kind === "control" && record.takeId === 1);
      await expect.poll(taken).toMatchObject({ owner: "self", take: "taken" });
      const control = taken();
      if (control?.kind !== "control") throw new Error("Missing takeover receipt.");
      const { epoch } = control;
      send(
        channel,
        { kind: "input", mountId: 1, epoch, seq: 1, data: Uint8Array.of(0x61) },
        { kind: "input", mountId: 1, epoch, seq: 2, data: Uint8Array.of(0x62), trace: true },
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
          { kind: "input_receipt", mountId: 1, seq: 1, result: "accepted" },
          {
            kind: "input_receipt",
            mountId: 1,
            seq: 2,
            result: "accepted",
            ...(!relay && { writtenAt: DIAGNOSTIC_WRITE_TIME }),
          },
          { kind: "input_receipt", mountId: 1, seq: 3, result: "accepted" },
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
          Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, result })),
        ),
      );
    };

    socket.on("data", (chunk: Buffer) => {
      buf = buf.length > 0 ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length > 0) {
        if (!framed) {
          const nl = buf.indexOf(10);
          if (nl < 0) return;
          const req = JSON.parse(buf.subarray(0, nl).toString()) as { id: number; method: string };
          buf = buf.subarray(nl + 1);
          if (req.method === "hello") {
            socket.write(
              `${JSON.stringify({
                jsonrpc: "2.0",
                id: req.id,
                result: { generation: 1, framed: true, core: { id: "core-1", name: "mac" } },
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
            terminals: [{ address: "t1", name: "job", state: "live", cols: 80, rows: 24 }],
          });
          continue;
        }
        if (req.method === "terminal.list") {
          reply(req.id, {
            terminals: [{ address: "t1", name: "job", state: "live", cols: 80, rows: 24 }],
            machines: [],
          });
          continue;
        }
        if (req.method === "terminal.get") {
          terminalGetCalls += 1;
          reply(req.id, { address: "t1", name: "job", state: "finished", exit_code: 0 });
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
            terminal: { address: "t1", pid: 500, created_ms: 1000, cols: 80, rows: 24 },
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
    send(channel, { kind: "mount", mountId: 1, visible: false, reference: reference("t1") });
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
              data: { exit_code: 0, finished_ms: 9999 },
            },
          })}\n`,
        ),
      ),
    );
    await expect
      .poll(() => coreSessions.projection?.findCandidate("core-1", "t1")?.state)
      .toBe("finished");

    const getCallsBeforePresize = terminalGetCalls;
    send(channel, { kind: "take", mountId: 1, takeId: 7, cols: 100, rows: 30 });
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
