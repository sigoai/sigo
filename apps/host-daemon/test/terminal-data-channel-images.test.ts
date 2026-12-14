import { rmSync } from "node:fs";

import {
  MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
  TERMINAL_RECORDS_CONTENT_TYPE,
  TERMINAL_RECORDS_PATH,
  TERMINAL_RECORDS_PROTOCOL,
  type DownstreamRecord,
  type UpstreamRecord,
} from "@sigo/terminals/contract";
import { afterEach, expect, test } from "vitest";

import type { OpenImageLanding } from "../src/terminal-data-images.ts";
import { TERMINAL_RECORDS_STREAM_ROUTE } from "../src/terminal-records-socket.ts";
import {
  roots,
  fakeCore,
  peer,
  ownerAccess,
  send,
  reference,
  fakeLanding,
} from "./terminal-data-channel-fixture.ts";

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, {
      recursive: true,
      force: true,
    });
});

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQrXj9HwAElgJ4oi6TDwAAAABJRU5ErkJggg==",
  "base64",
);
async function takenMount(open: OpenImageLanding) {
  const core = fakeCore(
    {
      t1: [],
    },
    open,
  );
  const client = peer();
  const channel = core.channels.open(ownerAccess(), client.transport);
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
    cols: 80,
    rows: 24,
  });
  await expect
    .poll(() => client.records.find((record) => record.kind === "control" && record.takeId === 1))
    .toMatchObject({
      take: "taken",
    });
  const taken = client.records.find((record) => record.kind === "control" && record.takeId === 1);
  if (taken?.kind !== "control") throw new Error("没有接管回执。");
  return {
    ...core,
    client,
    channel,
    epoch: taken.epoch,
  };
}
function imageRecords(epoch: number, bytes: Buffer, seq = 1, bracketed = true): UpstreamRecord[] {
  const base = {
    kind: "image",
    mountId: 1,
    pasteId: 3,
    epoch,
    imageType: "image/png",
  } as const;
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
  send(channel, {
    kind: "input",
    mountId: 1,
    epoch,
    seq: 7,
    data: Uint8Array.of(0x78),
  });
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
  send(channel, {
    kind: "paste_cancel",
    mountId: 1,
    pasteId: 3,
  });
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
  const { channels, written } = fakeCore({
    t1: [],
  });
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
      kind: "take",
      mountId: 1,
      takeId: 1,
      cols: 90,
      rows: 30,
    },
  );
  await expect
    .poll(() => client.records.find((record) => record.kind === "control" && record.takeId === 1))
    .toMatchObject({
      take: "taken",
      owner: "self",
    });
  expect(written.map(({ command }) => command)).toEqual(["resize 90x30"]);
});
test("挂载失败前到的接管：回 unmounted，不留悬而未决的接管", async () => {
  const { channels } = fakeCore({});
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(
    channel,
    {
      kind: "mount",
      mountId: 1,
      visible: true,
      reference: reference("missing"),
    },
    {
      kind: "take",
      mountId: 1,
      takeId: 1,
      cols: 90,
      rows: 30,
    },
  );
  // A take arriving when the mount is already gone still replies unmounted (so the client cleans up) and never leaves a pending take without a control reply.
  await expect
    .poll(() => client.records.find((record) => record.kind === "unmounted"))
    .toEqual({
      kind: "unmounted",
      mountId: 1,
      reason: "terminal_unavailable",
    });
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
