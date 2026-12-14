import { rmSync } from "node:fs";

import { type DownstreamRecord } from "@sigo/terminals/contract";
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

const KITTY_OK = new TextEncoder().encode("\x1b_Gi=31;OK\x1b\\");
const kittyHex = Buffer.from(KITTY_OK).toString("hex");
function takeReply(records: DownstreamRecord[], takeId: number) {
  const record = records.findLast((item) => item.kind === "control" && item.takeId === takeId);
  if (record?.kind !== "control") throw new Error(`No reply for take ${takeId}.`);
  return record;
}

const COLORS = { fg: 0xededef, bg: 0x1d1d23, cursor: 0xededef };
const DARK = '"fg":"#ededef","bg":"#1d1d23","cursor":"#ededef"';

test("query replies (SIGO-353): observers are rejected and write nothing; the holder's reply goes to core as automatic input; cell pixels and colors reach core as FACTS on take and on change", async () => {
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
      kind: "cell",
      mountId: 1,
      width: 18,
      height: 36,
    },
    { kind: "colors", mountId: 1, ...COLORS },
  );
  await expect.poll(() => client.records.some((record) => record.kind === "control")).toBe(true);
  const observing = client.records.find((record) => record.kind === "control");
  if (observing?.kind !== "control") throw new Error("No control record.");
  // Observer: no lease, so the reply is refused and core sees no write (cell pixels wait for a lease).
  send(channel, {
    kind: "reply",
    mountId: 1,
    epoch: observing.epoch,
    seq: 1,
    data: KITTY_OK,
  });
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
    ]);
  expect(written).toEqual([]);
  send(channel, {
    kind: "take",
    mountId: 1,
    takeId: 1,
    cols: 80,
    rows: 24,
  });
  await expect.poll(() => takeReply(client.records, 1).take).toBe("taken");
  const { epoch } = takeReply(client.records, 1);
  send(
    channel,
    {
      kind: "reply",
      mountId: 1,
      epoch,
      seq: 2,
      data: KITTY_OK,
    },
    {
      kind: "cell",
      mountId: 1,
      width: 20,
      height: 40,
    },
    // Light theme; a value with leading zero bytes still reaches core as six hex digits (core ignores `#rgb`).
    { kind: "colors", mountId: 1, fg: 0x18181b, bg: 0xf9f9fa, cursor: 0x0000ff },
  );
  await expect
    .poll(() => written.map(({ command }) => command))
    .toEqual([
      "resize 80x24",
      `facts {"cell":[18,36],${DARK}}`,
      `automatic ${kittyHex}`,
      `facts {"cell":[20,40],${DARK}}`,
      'facts {"cell":[20,40],"fg":"#18181b","bg":"#f9f9fa","cursor":"#0000ff"}',
    ]);
  expect(client.records.findLast((record) => record.kind === "input_receipt")).toEqual({
    kind: "input_receipt",
    mountId: 1,
    seq: 2,
    result: "accepted",
  });
});
test("query replies (SIGO-353): a background presize lease reports cell pixels but never answers; a late reply for an ended mount gets one receipt", async () => {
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
      visible: false,
      reference: reference("t1"),
    },
    {
      kind: "cell",
      mountId: 1,
      width: 18,
      height: 36,
    },
  );
  await expect.poll(() => client.records.some((record) => record.kind === "control")).toBe(true);
  send(channel, {
    kind: "take",
    mountId: 1,
    takeId: 1,
    cols: 100,
    rows: 30,
  });
  await expect.poll(() => takeReply(client.records, 1).take).toBe("taken");
  const { epoch } = takeReply(client.records, 1);
  send(channel, {
    kind: "reply",
    mountId: 1,
    epoch,
    seq: 1,
    data: KITTY_OK,
  });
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
    ]);
  expect(written.map(({ command }) => command)).toEqual([
    "resize 100x30",
    'facts {"cell":[18,36]}',
  ]);
  send(
    channel,
    {
      kind: "reply",
      mountId: 9,
      epoch: 1,
      seq: 2,
      data: KITTY_OK,
    },
    {
      kind: "cell",
      mountId: 9,
      width: 18,
      height: 36,
    },
    { kind: "colors", mountId: 9, ...COLORS },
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
  // The late cell size and colors are ignored silently: one unmounted answer (for the reply), no protocol error.
  expect(
    client.records.filter((record) => record.kind === "unmounted" && record.mountId === 9),
  ).toHaveLength(1);
  expect(client.ended).toEqual([]);
});
test("query replies across a takeover handoff (SIGO-353): the previous holder's in-flight reply is rejected and never written; the new holder's reply is written exactly once", async () => {
  const { channels, written } = fakeCore({
    t1: [],
  });
  const first = peer();
  const firstChannel = channels.open(ownerAccess(), first.transport);
  send(firstChannel, {
    kind: "mount",
    mountId: 1,
    visible: true,
    reference: reference("t1"),
  });
  await expect.poll(() => first.records.some((record) => record.kind === "control")).toBe(true);
  send(firstChannel, {
    kind: "take",
    mountId: 1,
    takeId: 1,
    cols: 80,
    rows: 24,
  });
  await expect.poll(() => takeReply(first.records, 1).take).toBe("taken");
  const firstEpoch = takeReply(first.records, 1).epoch;
  send(firstChannel, {
    kind: "reply",
    mountId: 1,
    epoch: firstEpoch,
    seq: 1,
    data: KITTY_OK,
  });
  await expect
    .poll(() => written.filter(({ command }) => command.startsWith("automatic")))
    .toHaveLength(1);
  const second = peer();
  const secondChannel = channels.open(
    {
      ...ownerAccess(),
      controlScopeId: "owner:session-2",
    },
    second.transport,
  );
  send(secondChannel, {
    kind: "mount",
    mountId: 1,
    visible: true,
    reference: reference("t1"),
  });
  await expect.poll(() => second.records.some((record) => record.kind === "control")).toBe(true);
  send(secondChannel, {
    kind: "take",
    mountId: 1,
    takeId: 1,
    cols: 70,
    rows: 20,
  });
  await expect.poll(() => takeReply(second.records, 1).take).toBe("taken");
  const secondEpoch = takeReply(second.records, 1).epoch;

  // The first client answered a query it saw before learning of the handoff: its epoch is stale now.
  send(firstChannel, {
    kind: "reply",
    mountId: 1,
    epoch: firstEpoch,
    seq: 2,
    data: KITTY_OK,
  });
  send(secondChannel, {
    kind: "reply",
    mountId: 1,
    epoch: secondEpoch,
    seq: 1,
    data: KITTY_OK,
  });
  await expect
    .poll(() => first.records.findLast((record) => record.kind === "input_receipt"))
    .toMatchObject({
      kind: "input_receipt",
      mountId: 1,
      seq: 2,
      result: "rejected",
    });
  await expect
    .poll(() => second.records.filter((record) => record.kind === "input_receipt"))
    .toEqual([
      {
        kind: "input_receipt",
        mountId: 1,
        seq: 1,
        result: "accepted",
      },
    ]);
  expect(written.map(({ command }) => command)).toEqual([
    "resize 80x24",
    `automatic ${kittyHex}`,
    "resize 70x20",
    `automatic ${kittyHex}`,
  ]);
});
test("卸载与断开：卸载放掉该终端的 core 查看流；对端断开放掉全部", async () => {
  const { channels, released } = fakeCore({
    t1: [],
    t2: [],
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
      kind: "mount",
      mountId: 2,
      visible: true,
      reference: reference("t2"),
    },
  );
  await expect.poll(() => client.records.filter(({ kind }) => kind === "size").length).toBe(2);
  send(channel, {
    kind: "unmount",
    mountId: 1,
  });
  await expect.poll(() => released).toEqual(["t1"]);
  await expect
    .poll(() => client.records)
    .toContainEqual({
      kind: "unmounted",
      mountId: 1,
      reason: "unmounted",
    });
  channel.close();
  await expect.poll(() => released.toSorted()).toEqual(["t1", "t2"]);
  expect(channels.size).toBe(0);
});
