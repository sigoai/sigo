import { rmSync } from "node:fs";

import { CoreSessions, type CoreSession } from "@sigo/environment/server";
import {
  decodeDownstreamRecord,
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
  TerminalRecordReader,
  type DownstreamRecord,
} from "@sigo/terminals/contract";
import { TerminalControl } from "@sigo/terminals/server";
import { afterEach, expect, test, vi } from "vitest";

import { TerminalDataChannels } from "../src/terminal-data-channel.ts";
import {
  roots,
  ENVIRONMENT,
  ownerAccess,
  send,
  reference,
  unused,
} from "./terminal-data-channel-fixture.ts";

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, {
      recursive: true,
      force: true,
    });
});

type StreamEvent =
  | {
      kind: "data";
      data: Uint8Array;
    }
  | {
      kind: "resize";
      cols: number;
      rows: number;
    };
function pushCore(addresses: readonly string[]) {
  const subscribers = new Map<
    string,
    Set<{
      queue: StreamEvent[];
      wake?: () => void;
    }>
  >();
  const closed = new Set<string>();
  for (const address of addresses) subscribers.set(address, new Set());
  async function* channel(address: string, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    const group = subscribers.get(address);
    if (!group) return;
    const sub: {
      queue: StreamEvent[];
      wake?: () => void;
    } = {
      queue: [],
    };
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
          signal.addEventListener("abort", onAbort, {
            once: true,
          });
        });
      }
    } finally {
      group.delete(sub);
    }
  }
  const core: CoreSession = {
    coreId: "core-1",
    name: "core",
    directory: {
      terminals: addresses.map((address) => ({
        address,
        state: "live",
      })),
    },
    async *observe(address, signal, onRoute) {
      onRoute?.({
        socket: "/core.sock",
        coreId: "core-1",
        address,
        pid: 41,
        createdMs: 7,
      });
      yield {
        kind: "resize",
        cols: 80,
        rows: 24,
      };
      yield* channel(address, signal);
    },
    async openActive(address, _grid, signal) {
      // Core fans every push to each open channel of the terminal, active ones included.
      return {
        send: () => true,
        events: channel(address, signal),
      };
    },
    readDirectory: unused,
    documents: unused,
    terminal: async (address) => ({
      address,
      state: closed.has(address) ? "finished" : "live",
    }),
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
function meteredPeer() {
  const reader = new TerminalRecordReader(decodeDownstreamRecord);
  const records: DownstreamRecord[] = [];
  const sends: {
    byteLength: number;
    records: DownstreamRecord[];
  }[] = [];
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
        sends.push({
          byteLength: bytes.byteLength,
          records: batch,
        });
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

test("同一底层终端同时存在聚焦挂载与后台挂载时，后台挂载不触发竞争节拍以免反压 core（SIGO-323）", async () => {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout"],
  });
  try {
    const core = pushCore(["t1"]);
    const client = meteredPeer();
    const channel = core.channels.open(ownerAccess(), client.transport);
    send(
      channel,
      {
        kind: "mount",
        mountId: 1,
        visible: true,
        reference: reference("t1"),
      },
      {
        kind: "mount",
        mountId: 2,
        visible: false,
        reference: reference("t1"),
      },
    );
    await flushMicrotasks();
    send(channel, {
      kind: "take",
      mountId: 1,
      takeId: 1,
      cols: 80,
      rows: 24,
    });
    await flushMicrotasks();
    // Background mount receives 4 x 64 KiB back-to-back: since it shares underlying terminal t1 with the focused mount, it skips contention ticks and flushes all without advancing timers.
    const block = new Uint8Array(MAX_TERMINAL_OUTPUT_CHUNK_BYTES).fill(0x58);
    for (let i = 0; i < 4; i += 1)
      core.push("t1", {
        kind: "data",
        data: block,
      });
    await flushMicrotasks(64);
    expect(client.output(1).length / 2).toBe(4 * MAX_TERMINAL_OUTPUT_CHUNK_BYTES);
    expect(client.output(2).length / 2).toBe(4 * MAX_TERMINAL_OUTPUT_CHUNK_BYTES);
  } finally {
    vi.useRealTimers();
  }
});
test("控制记录与生命周期保序（SIGO-323）：size 前先刷出缓冲；unmount 丢弃未发缓冲；close/end 清定时器不再发送", async () => {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout"],
  });
  try {
    const core = pushCore(["t1", "t2"]);
    const client = meteredPeer();
    const channel = core.channels.open(ownerAccess(), client.transport);
    send(
      channel,
      {
        kind: "mount",
        mountId: 1,
        visible: true,
        reference: reference("t1"),
      },
      {
        kind: "mount",
        mountId: 2,
        visible: true,
        reference: reference("t2"),
      },
    );
    await vi.waitFor(() =>
      expect(client.records.filter((record) => record.kind === "size")).toHaveLength(2),
    );

    // 1. t1 sends an initial packet to enter burst state, then a buffered small packet, followed immediately by resize: buffered output must arrive before size.
    core.push("t1", {
      kind: "data",
      data: Uint8Array.of(0x41),
    });
    await vi.waitFor(() => expect(client.output(1)).toBe("41"));
    core.push("t1", {
      kind: "data",
      data: Uint8Array.of(0x42),
    });
    core.push("t1", {
      kind: "resize",
      cols: 100,
      rows: 30,
    });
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
    core.push("t2", {
      kind: "data",
      data: Uint8Array.of(0x51),
    });
    await vi.waitFor(() => expect(client.output(2)).toBe("51"));
    core.push("t2", {
      kind: "data",
      data: Uint8Array.of(0x52),
    });
    await Promise.resolve();
    await Promise.resolve();
    send(channel, {
      kind: "unmount",
      mountId: 2,
    });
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
    core.push("t1", {
      kind: "data",
      data: Uint8Array.of(0x43),
    });
    await vi.waitFor(() => expect(client.output(1)).toBe("414243"));
    core.push("t1", {
      kind: "data",
      data: Uint8Array.of(0x44),
    });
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
