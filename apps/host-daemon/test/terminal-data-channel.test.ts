import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CoreSessions, type CoreSession } from "@sigo/environment/server";
import { encodeFrame, FRAME_KIND } from "@sigo/hc-rpc";
import {
  decodeDownstreamRecord,
  encodeTerminalRecords,
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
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

type StreamEvent =
  | { kind: "data"; data: Uint8Array }
  | { kind: "resize"; cols: number; rows: number };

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
