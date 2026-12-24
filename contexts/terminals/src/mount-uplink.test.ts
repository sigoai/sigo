import { describe, expect, test } from "vitest";

import type { ControlRecord } from "./contract.ts";
import { MountUplink } from "./mount-uplink.ts";

const control = (epoch: number, takeId = 0, take: ControlRecord["take"] = "none"): ControlRecord =>
  takeId
    ? {
        kind: "control",
        mountId: 3,
        epoch,
        takeId,
        take,
        ...(take === "taken" && { grid: { cols: 80, rows: 24 } }),
        owner: take === "taken" ? "self" : "none",
        viewers: [],
      }
    : { kind: "control", mountId: 3, epoch, takeId: 0, take: "none", owner: "none", viewers: [] };

describe("MountUplink：Web worker 与手机共用的上行对账", () => {
  test("输入按 64 KiB 切片，每片一个递增序号，带当前代次", () => {
    const uplink = new MountUplink<string>(3);
    uplink.control(control(2));
    const records = uplink.input(new Uint8Array(64 * 1024 + 1), "a");
    expect(
      records.map(({ kind, mountId, epoch, seq, data }) => [
        kind,
        mountId,
        epoch,
        seq,
        data.byteLength,
      ]),
    ).toEqual([
      ["input", 3, 2, 1, 64 * 1024],
      ["input", 3, 2, 2, 1],
    ]);
    expect(uplink.input(Uint8Array.of(1), "b", 7)[0]).toMatchObject({ epoch: 7, seq: 3 });
  });

  test("图片按 32 KiB 切片，与输入共用序号，末片标 last", () => {
    const uplink = new MountUplink<string>(3);
    uplink.control(control(4));
    uplink.input(Uint8Array.of(1), "key");
    const image = {
      pasteId: 9,
      type: "image/png",
      data: new Uint8Array(32 * 1024 + 2),
      bracketed: true,
    } as const;
    expect(
      uplink
        .image(image, "img")
        .map(
          (record) =>
            record.kind === "image" && [
              record.seq,
              record.epoch,
              record.offset,
              record.last,
              record.data.byteLength,
              record.total,
            ],
        ),
    ).toEqual([
      [2, 4, 0, false, 32 * 1024, 32 * 1024 + 2],
      [3, 4, 32 * 1024, true, 2, 32 * 1024 + 2],
    ]);
  });

  test("回执按序号找回发送者，并从在途里去掉", () => {
    const uplink = new MountUplink<string>(3);
    uplink.input(Uint8Array.of(1), "a");
    uplink.input(Uint8Array.of(2), "b");
    expect(
      uplink.receipt({
        kind: "input_receipt",
        mountId: 3,
        seq: 2,
        result: "rejected",
        reason: "stale_epoch",
      }),
    ).toEqual({
      token: "b",
      result: "rejected",
      reason: "stale_epoch",
    });
    expect(
      uplink.receipt({ kind: "input_receipt", mountId: 3, seq: 2, result: "accepted" }),
    ).toBeUndefined();
    expect(
      uplink.receipt({ kind: "input_receipt", mountId: 3, seq: 1, result: "accepted" }),
    ).toEqual({ token: "a", result: "accepted" });
  });

  test("被拒后取回从那条起还在途的发送，按发送顺序", () => {
    const uplink = new MountUplink<string>(3);
    for (const token of ["a", "b", "c"]) uplink.input(Uint8Array.of(1), token);
    expect(uplink.takeInflight(2)).toEqual(["b", "c"]);
    expect(uplink.takeInflight()).toEqual(["a"]);
    expect(uplink.takeInflight()).toEqual([]);
  });

  test("接管按 takeId 对账：只有最新一次接管的回执算数，代次跟着控制记录走", () => {
    const uplink = new MountUplink<string>(3);
    expect(uplink.take({ cols: 80, rows: 24 })).toEqual({
      kind: "take",
      mountId: 3,
      takeId: 1,
      cols: 80,
      rows: 24,
    });
    uplink.take({ cols: 90, rows: 30 }, 5);
    expect(uplink.pendingTake).toBe(5);
    expect(uplink.control(control(2, 1, "taken"))).toEqual({
      takeId: 1,
      take: "taken",
      latest: false,
    });
    expect(uplink.pendingTake).toBe(5);
    expect(uplink.control(control(3, 5, "conflict"))).toEqual({
      takeId: 5,
      take: "conflict",
      latest: true,
    });
    expect(uplink.pendingTake).toBeUndefined();
    expect(uplink.epoch).toBe(3);
    expect(uplink.control(control(4))).toBeUndefined();
  });

  test("放弃在途接管后，迟到的回执不再算数", () => {
    const uplink = new MountUplink<string>(3);
    uplink.take({ cols: 80, rows: 24 });
    uplink.abandonTake();
    expect(uplink.pendingTake).toBeUndefined();
    expect(uplink.control(control(2, 1, "taken"))).toBeUndefined();
  });

  test("撤回一次发送的其余分片：之后它们的回执不再认", () => {
    const uplink = new MountUplink<string>(3);
    uplink.input(new Uint8Array(64 * 1024 + 1), "big");
    uplink.input(Uint8Array.of(1), "next");
    uplink.forget("big");
    expect(
      uplink.receipt({ kind: "input_receipt", mountId: 3, seq: 2, result: "accepted" }),
    ).toBeUndefined();
    expect(uplink.takeInflight()).toEqual(["next"]);
  });

  test("a query reply is one record in the input sequence space with the current epoch (SIGO-353)", () => {
    const uplink = new MountUplink<string>(3);
    uplink.control(control(4));
    uplink.input(Uint8Array.of(1), "key");
    const reply = uplink.reply(Uint8Array.of(0x1b, 0x5f, 0x47), "reply");
    expect(reply).toMatchObject({ kind: "reply", mountId: 3, epoch: 4, seq: 2 });
    expect(
      uplink.receipt({
        kind: "input_receipt",
        mountId: 3,
        seq: 2,
        result: "rejected",
        reason: "stale_epoch",
      }),
    ).toEqual({ token: "reply", result: "rejected", reason: "stale_epoch" });
  });

  test("empty or oversized replies produce no record and consume no sequence number (SIGO-353)", () => {
    const uplink = new MountUplink<string>(3);
    expect(uplink.reply(new Uint8Array(0), "empty")).toBeUndefined();
    expect(uplink.reply(new Uint8Array(4 * 1024 + 1), "big")).toBeUndefined();
    expect(uplink.input(Uint8Array.of(1), "key")[0]).toMatchObject({ seq: 1 });
  });
});
