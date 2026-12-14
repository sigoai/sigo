import { rmSync } from "node:fs";

import { CoreSessions, type CoreSession } from "@sigo/environment/server";
import {
  decodeDownstreamRecord,
  TerminalRecordReader,
  type DownstreamRecord,
} from "@sigo/terminals/contract";
import { TerminalControl } from "@sigo/terminals/server";
import { afterEach, expect, test } from "vitest";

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

test("刷屏背压下聚焦/小包交互挂载优先出队（SIGO-323）：不被刷屏 drained() 饿死，所有挂载字节完整保序", async () => {
  const core = pushCore(["f1", "f2", "f3", "f4", "focus"]);
  const client = meteredPeer();
  const channel = core.channels.open(ownerAccess(), client.transport);
  send(
    channel,
    {
      kind: "mount",
      mountId: 1,
      visible: true,
      reference: reference("f1"),
    },
    {
      kind: "mount",
      mountId: 2,
      visible: true,
      reference: reference("f2"),
    },
    {
      kind: "mount",
      mountId: 3,
      visible: true,
      reference: reference("f3"),
    },
    {
      kind: "mount",
      mountId: 4,
      visible: true,
      reference: reference("f4"),
    },
    {
      kind: "mount",
      mountId: 5,
      visible: true,
      reference: reference("focus"),
    },
  );
  await expect.poll(() => client.records.filter((r) => r.kind === "size").length).toBe(5);

  // Mount 5 takes control and sends input, marking it as the focused interactive mount.
  send(channel, {
    kind: "take",
    mountId: 5,
    takeId: 1,
    cols: 80,
    rows: 24,
  });
  await expect
    .poll(() =>
      client.records.find((r) => r.kind === "control" && r.mountId === 5 && r.takeId === 1),
    )
    .toMatchObject({
      take: "taken",
      owner: "self",
    });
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
    core.push("f1", {
      kind: "data",
      data: floodBlock(0x41 + round),
    });
    core.push("f2", {
      kind: "data",
      data: floodBlock(0x51 + round),
    });
    core.push("f3", {
      kind: "data",
      data: floodBlock(0x61 + round),
    });
    core.push("f4", {
      kind: "data",
      data: floodBlock(0x71 + round),
    });
  }
  await expect.poll(() => client.pending).toBeGreaterThan(0);
  // Let the 4 flooding mounts run several microtask rounds, confirming normal flooding stays capped at the low watermark (well below 1 MiB) without filling the pipe.
  await new Promise((resolve) => setTimeout(resolve, 15));
  expect(client.pending).toBeLessThan(512 * 1024);

  // Flooding streams are paused at normal high water and not yet drained; focused mount receives 2 consecutive 1-byte echoes that must cut in immediately without starving behind drained().
  core.push("focus", {
    kind: "data",
    data: Uint8Array.of(0x78),
  });
  await expect.poll(() => client.output(5)).toBe("78");
  send(channel, {
    kind: "input",
    mountId: 5,
    epoch: taken.epoch,
    seq: 2,
    data: Uint8Array.of(0x79),
  });
  core.push("focus", {
    kind: "data",
    data: Uint8Array.of(0x79),
  });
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
    {
      kind: "mount",
      mountId: 1,
      visible: true,
      reference: reference("flood"),
    },
    {
      kind: "mount",
      mountId: 2,
      visible: true,
      reference: reference("focus"),
    },
  );
  await expect.poll(() => client.records.filter((r) => r.kind === "size").length).toBe(2);

  // Mark mount 2 as the focused mount first.
  send(channel, {
    kind: "take",
    mountId: 2,
    takeId: 1,
    cols: 80,
    rows: 24,
  });
  await expect
    .poll(() =>
      client.records.find((r) => r.kind === "control" && r.mountId === 2 && r.takeId === 1),
    )
    .toMatchObject({
      take: "taken",
      owner: "self",
    });

  // Push pending past the 1 MiB high watermark so large outputs on both sides pause waiting for drained().
  client.setHoldAck(true);
  for (let i = 0; i < 20; i += 1)
    core.push("focus", {
      kind: "data",
      data: new Uint8Array(64 * 1024).fill(0x61),
    });
  await expect.poll(() => client.pending).toBeGreaterThanOrEqual(1024 * 1024);

  // Both sides enqueue new chunks while waiting on backpressure (flood enqueues first, focus second, but > 4 KiB also waits for drained).
  core.push("flood", {
    kind: "data",
    data: new Uint8Array(64 * 1024).fill(0x42),
  });
  core.push("focus", {
    kind: "data",
    data: new Uint8Array(16 * 1024).fill(0x63),
  });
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
