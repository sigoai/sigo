import { rmSync } from "node:fs";

import { afterEach, expect, test } from "vitest";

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

test("本机持有的终端转到后台（ADR-0016 修订）：输入挂起，PTY 仍按这台设备的窗格尺寸 resize；别人接管后不再跟", async () => {
  const { channels, written } = fakeCore({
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
  await expect.poll(() => client.records.some((record) => record.kind === "control")).toBe(true);
  send(channel, {
    kind: "take",
    mountId: 1,
    takeId: 1,
    cols: 100,
    rows: 30,
  });
  await expect
    .poll(() => client.records.some((record) => record.kind === "control" && record.takeId === 1))
    .toBe(true);
  // Tab moves to background: control state becomes unholdable for input (suspended), and generation advances.
  send(channel, {
    kind: "visibility",
    mountId: 1,
    visible: false,
  });
  await expect
    .poll(() => client.records.at(-1))
    .toMatchObject({
      kind: "control",
      owner: "none",
    });
  const hidden = client.records.at(-1);
  if (hidden?.kind !== "control") throw new Error("没有挂起后的控制状态。");
  send(
    channel,
    {
      kind: "resize",
      mountId: 1,
      epoch: hidden.epoch,
      cols: 90,
      rows: 20,
    },
    {
      kind: "input",
      mountId: 1,
      epoch: hidden.epoch,
      seq: 6,
      data: Uint8Array.of(0x61),
    },
  );
  // Size writes to core, input does not (background does not count as attention).
  await expect
    .poll(() => written.map(({ command }) => command))
    .toEqual(["resize 100x30", "resize 90x20"]);

  // Once another device takes control, background resizes no longer write.
  const other = peer();
  const otherChannel = channels.open(
    {
      ...ownerAccess(),
      controlScopeId: "owner:session-2",
    },
    other.transport,
  );
  send(otherChannel, {
    kind: "mount",
    mountId: 1,
    visible: true,
    reference: reference("t1"),
  });
  await expect.poll(() => other.records.some((record) => record.kind === "control")).toBe(true);
  send(otherChannel, {
    kind: "take",
    mountId: 1,
    takeId: 1,
    cols: 70,
    rows: 10,
  });
  await expect
    .poll(() => written.map(({ command }) => command))
    .toEqual(["resize 100x30", "resize 90x20", "resize 70x10"]);
  send(channel, {
    kind: "resize",
    mountId: 1,
    epoch: hidden.epoch,
    cols: 60,
    rows: 9,
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(written.map(({ command }) => command)).toEqual([
    "resize 100x30",
    "resize 90x20",
    "resize 70x10",
  ]);
});
test("后台挂载的接管是预定尺寸（SIGO-299）：PTY 按本设备尺寸 resize、租约挂起不收输入；变为可见再接管同尺寸即持有，不再 resize", async () => {
  const { channels, written } = fakeCore({
    t1: [],
  });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(channel, {
    kind: "mount",
    mountId: 1,
    visible: false,
    reference: reference("t1"),
  });
  await expect.poll(() => client.records.some((record) => record.kind === "control")).toBe(true);
  send(channel, {
    kind: "take",
    mountId: 1,
    takeId: 1,
    cols: 100,
    rows: 30,
  });
  await expect
    .poll(() => client.records.find((record) => record.kind === "control" && record.takeId === 1))
    .toMatchObject({
      take: "taken",
      owner: "none",
    });
  const presized = client.records.find(
    (record) => record.kind === "control" && record.takeId === 1,
  );
  if (presized?.kind !== "control") throw new Error("没有预定尺寸的回执。");
  // Background does not count as attention: input is not written; subsequent pane resizes still write (suspended local lease).
  send(
    channel,
    {
      kind: "input",
      mountId: 1,
      epoch: presized.epoch,
      seq: 1,
      data: Uint8Array.of(0x61),
    },
    {
      kind: "resize",
      mountId: 1,
      epoch: presized.epoch,
      cols: 90,
      rows: 30,
    },
  );
  await expect
    .poll(() => written.map(({ command }) => command))
    .toEqual(["resize 100x30", "resize 90x30"]);
  // Open it: becomes visible then takes control, holding input while PTY already matches this size.
  send(
    channel,
    {
      kind: "visibility",
      mountId: 1,
      visible: true,
    },
    {
      kind: "take",
      mountId: 1,
      takeId: 2,
      cols: 90,
      rows: 30,
    },
  );
  await expect
    .poll(() => client.records.find((record) => record.kind === "control" && record.takeId === 2))
    .toMatchObject({
      take: "taken",
      owner: "self",
    });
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
      {
        kind: "input_receipt",
        mountId: 1,
        seq: 1,
        result: "rejected",
        reason: "not_held",
      },
      {
        kind: "input_receipt",
        mountId: 1,
        seq: 2,
        result: "accepted",
      },
    ]);
});
test("后台预定尺寸不抢别的设备持有的终端（SIGO-299）：回 conflict，PTY 尺寸与持有方不变", async () => {
  const { channels, written } = fakeCore({
    t1: [],
  });
  const holder = peer();
  const holderChannel = channels.open(
    {
      ...ownerAccess(),
      controlScopeId: "owner:session-2",
    },
    holder.transport,
  );
  send(holderChannel, {
    kind: "mount",
    mountId: 1,
    visible: true,
    reference: reference("t1"),
  });
  await expect.poll(() => holder.records.some((record) => record.kind === "control")).toBe(true);
  send(holderChannel, {
    kind: "take",
    mountId: 1,
    takeId: 1,
    cols: 70,
    rows: 10,
  });
  await expect
    .poll(() => holder.records.find((record) => record.kind === "control" && record.takeId === 1))
    .toMatchObject({
      take: "taken",
      owner: "self",
    });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(channel, {
    kind: "mount",
    mountId: 1,
    visible: false,
    reference: reference("t1"),
  });
  await expect.poll(() => client.records.some((record) => record.kind === "control")).toBe(true);
  send(channel, {
    kind: "take",
    mountId: 1,
    takeId: 1,
    cols: 100,
    rows: 30,
  });
  await expect
    .poll(() => client.records.find((record) => record.kind === "control" && record.takeId === 1))
    .toMatchObject({
      take: "conflict",
      owner: "other",
    });
  // Even when the holder moves to background (lease suspended), do not steal: its size remains active.
  send(holderChannel, {
    kind: "visibility",
    mountId: 1,
    visible: false,
  });
  await expect
    .poll(() => holder.records.at(-1))
    .toMatchObject({
      owner: "none",
    });
  send(channel, {
    kind: "take",
    mountId: 1,
    takeId: 2,
    cols: 100,
    rows: 30,
  });
  await expect
    .poll(() => client.records.find((record) => record.kind === "control" && record.takeId === 2))
    .toMatchObject({
      take: "conflict",
    });
  expect(written.map(({ command }) => command)).toEqual(["resize 70x10"]);
  expect(holder.records.at(-1)).toMatchObject({
    owner: "none",
  });
});
