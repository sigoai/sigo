import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Access } from "@sigo/access/server";
import { afterEach, expect, test, vi } from "vitest";

import { channelAccess } from "../src/device-api.ts";
import {
  roots,
  fakeCore,
  peer,
  ownerAccess,
  send,
  reference,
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

test("不存在的终端：unmounted terminal_unavailable，通道照常", async () => {
  const { channels } = fakeCore({
    t1: [Uint8Array.of(0x41)],
  });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(
    channel,
    {
      kind: "mount",
      mountId: 1,
      visible: true,
      reference: reference("t9"),
    },
    {
      kind: "mount",
      mountId: 2,
      visible: true,
      reference: reference("t1"),
    },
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
    {
      t1: [Uint8Array.of(0x41)],
      t2: [Uint8Array.of(0x42)],
    },
    undefined,
    {
      t1: "live",
      t2: "finished",
    },
  );
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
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
  await expect
    .poll(() =>
      client.records
        .filter((record) => record.kind === "unmounted")
        .sort((a, b) => a.mountId - b.mountId),
    )
    .toEqual([
      {
        kind: "unmounted",
        mountId: 1,
        reason: "core_unavailable",
      },
      {
        kind: "unmounted",
        mountId: 2,
        reason: "terminal_ended",
      },
    ]);
  expect(client.ended).toEqual([]);
});
test("非法记录：通道以 protocol_error 结束，不跳过继续", async () => {
  const { channels, released } = fakeCore({
    t1: [],
  });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(channel, {
    kind: "mount",
    mountId: 1,
    visible: true,
    reference: reference("t1"),
  });
  await expect.poll(() => client.records.some(({ kind }) => kind === "size")).toBe(true);
  channel.receive(Uint8Array.of(1, 0, 0, 0, 0x7f));
  expect(client.records.at(-1)).toEqual({
    kind: "end",
    reason: "protocol_error",
  });
  expect(client.ended).toEqual(["protocol_error"]);
  await expect.poll(() => released).toEqual(["t1"]);
});
test("本机主人会话失效：通道以 session_ended 结束", async () => {
  const { channels } = fakeCore({
    t1: [],
  });
  const client = peer();
  const access = ownerAccess();
  channels.open(access, client.transport);
  access.end();
  await expect.poll(() => client.ended).toEqual(["session_ended"]);
  expect(client.records.at(-1)).toEqual({
    kind: "end",
    reason: "session_ended",
  });
});
test("另一个进程（sigo devices revoke）撤销设备：已开通道靠文件通知以 access_revoked 结束，不靠轮询", async () => {
  const { channels } = fakeCore({
    t1: [Uint8Array.of(0x41)],
  });
  const device = await trustedDevice();
  // CLI opens the same state directory in its own process to revoke; Host daemon's Access does not receive an in-process callback.
  const cli = new Access(device.root);
  // Freeze timers before opening the channel: polling implementations never fire, so only filesystem notifications can close the channel. Avoids wall-clock bounds under load.
  // Wait on the close event after revoke rather than expect.poll (poll advances timers under fake clocks, which would let polling pass).
  vi.useFakeTimers({
    toFake: ["setTimeout", "setInterval"],
  });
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
    cli.revokeLocalDevice(device.deviceId);
    await expect(client.closed).resolves.toBe("access_revoked");
    expect(client.ended).toEqual(["access_revoked"]);
  } finally {
    vi.useRealTimers();
    cli.close();
    device.close();
  }
});
