import { rmSync } from "node:fs";

import { CoreSessions, type CoreSession } from "@sigo/environment/server";
import {
  decodeDownstreamRecord,
  encodeTerminalRecords,
  TERMINAL_RECORDS_VERSION,
  TerminalRecordReader,
  type DownstreamRecord,
  type UpstreamRecord,
} from "@sigo/terminals/contract";
import { TerminalControl } from "@sigo/terminals/server";
import { afterEach, expect, test, vi } from "vitest";

import { TerminalDataChannels } from "../src/terminal-data-channel.ts";
import type { OpenImageLanding } from "../src/terminal-data-images.ts";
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
