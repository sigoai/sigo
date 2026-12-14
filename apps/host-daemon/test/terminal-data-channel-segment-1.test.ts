import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Access } from "@sigo/access/server";
import { CoreSessions, type CoreSession } from "@sigo/environment/server";
import {
  decodeDownstreamRecord,
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
  TerminalRecordReader,
  type DownstreamRecord,
} from "@sigo/terminals/contract";
import { TerminalControl } from "@sigo/terminals/server";
import { afterEach, expect, test, vi } from "vitest";

import { channelAccess } from "../src/device-api.ts";
import { TerminalDataChannels } from "../src/terminal-data-channel.ts";
import {
  roots,
  ENVIRONMENT,
  fakeCore,
  ownerAccess,
  peer,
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

async function trustedDevice() {
  const root = mkdtempSync(join(tmpdir(), "sigo-data-channel-"));
  roots.push(root);
  const access = new Access(root);
  const key = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const rawKey = key.publicKey
    .export({
      format: "der",
      type: "spki",
    })
    .subarray(-65);
  const { ticket } = access.issueTicket();
  expect(
    access.redeemChannelTicket(
      {
        ticket,
      },
      rawKey,
    ),
  ).toBe("trusted");
  const deviceId = access.listDevices()[0]?.id;
  if (!deviceId) throw new Error("Missing Trusted device.");
  const lifetime = new AbortController();
  const unwatch = access.watchAccessSession(
    {
      deviceId,
    },
    lifetime,
  );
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
      approvalStatus: () =>
        Promise.resolve({
          state: "expired",
        }),
      cancelPendingApproval: () => Promise.resolve(false),
      disconnect: () => lifetime.abort(),
    },
    {
      watchCore: () => () => undefined,
    },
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

test("a fresh channel can replay output without inheriting input authority", async () => {
  const { channels, echo } = fakeCore({
    t1: [Uint8Array.of(0x41)],
  });
  const access = {
    ...ownerAccess(),
    outputReplayScope: "device-enrollment",
  };
  const first = peer();
  const original = channels.open(
    {
      ...access,
      controlScopeId: "original-channel",
    },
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
      {
        ...access,
        controlScopeId: "replacement-channel",
      },
      second.transport,
    );
    send(
      replacement,
      {
        kind: "mount",
        mountId: 1,
        visible: true,
        reference: reference("t1"),
        resume: {
          cursor: {
            id: started.id,
            offset: 1,
          },
        },
      },
      {
        kind: "take",
        mountId: 1,
        takeId: 1,
        cols: 80,
        rows: 24,
        resume: true,
      },
    );
    await expect.poll(() => second.output(1)).toBe("42");
    expect(second.records).toContainEqual({
      ...started,
      offset: 1,
      snapshot: false,
    });
    await expect
      .poll(() => second.records.find((record) => record.kind === "control" && record.takeId === 1))
      .toMatchObject({
        take: "conflict",
      });
  } finally {
    channels.closeAll("shutdown");
  }
});
test("a Trusted device's Secure channel opens records and revocation ends the channel", async () => {
  const { channels, released } = fakeCore({
    t1: [Uint8Array.of(0x41)],
  });
  const device = await trustedDevice();
  try {
    const { workbench } = device;
    expect(await channels.authorize(workbench, undefined)).toBeUndefined();
    const client = peer();
    const channel = channels.open(workbench, client.transport);
    send(channel, {
      kind: "mount",
      mountId: 1,
      visible: true,
      reference: reference("t1"),
    });
    await expect.poll(() => client.output(1)).toBe("41");
    device.access.revokeLocalDevice(device.deviceId);
    expect(client.ended).toEqual(["access_revoked"]);
    expect(client.records.at(-1)).toEqual({
      kind: "end",
      reason: "access_revoked",
    });
    await expect.poll(() => released).toEqual(["t1"]);
    // A revoked channel can no longer open records.
    expect(await channels.authorize(workbench, undefined)).toBe("session_required");
  } finally {
    device.close();
  }
});
test("closing a Secure channel ends its records session while preserving device trust", async () => {
  const { channels } = fakeCore({
    t1: [],
  });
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
test("输出微批合包（SIGO-323）：空载小包零额外延迟直发；突发连续小块合并保序；满 64 KiB 立即刷出不等定时器", async () => {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout"],
  });
  try {
    const core = pushCore(["t1"]);
    const client = meteredPeer();
    const outputSends = () =>
      client.sends.filter((batch) => batch.records.some((record) => record.kind === "output"));
    const channel = core.channels.open(ownerAccess(), client.transport);
    send(channel, {
      kind: "mount",
      mountId: 1,
      visible: true,
      reference: reference("t1"),
    });
    await flushMicrotasks();
    expect(client.records.some((record) => record.kind === "size")).toBe(true);

    // 1. Idle small packet: flushed synchronously without advancing any timer.
    core.push("t1", {
      kind: "data",
      data: Uint8Array.of(0x78),
    });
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
    for (const part of burst)
      core.push("t1", {
        kind: "data",
        data: part,
      });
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
    core.push("t1", {
      kind: "data",
      data: half,
    });
    core.push("t1", {
      kind: "data",
      data: secondHalf,
    });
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
    core.push("t1", {
      kind: "data",
      data: Uint8Array.of(0x7a),
    });
    await flushMicrotasks();
    expect(outputSends()).toHaveLength(sendsBeforeIdleAgain + 1);
    expect(client.output(1).endsWith("7a")).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
