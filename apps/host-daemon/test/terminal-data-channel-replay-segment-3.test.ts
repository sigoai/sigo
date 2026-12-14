import { rmSync } from "node:fs";

import { afterEach, expect, test, vi } from "vitest";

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

test("下行记录按间隔合批成少数几条传输消息：刷屏时 core 一段段给的字节不逐段过端口（SIGO-296）", async () => {
  // Advance the clock per piece (0.5 ms between pieces) so results do not vary with machine load: under real timers slow machines take longer per turn and batch counts drift.
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "Date", "performance"],
  });
  try {
    const pieces = Array.from(
      {
        length: 50,
      },
      (_, index) => new Uint8Array(4096).fill(index),
    );
    // One event-loop turn between pieces: per-turn batching alone would still send one message per piece.
    const turn = () =>
      new Promise<void>((resolve) =>
        setImmediate(() => {
          vi.advanceTimersByTime(0.5);
          resolve();
        }),
      );
    const { channels } = fakeCore(
      {
        t1: pieces,
      },
      undefined,
      undefined,
      turn,
    );
    const client = peer();
    const messages: number[] = [];
    const channel = channels.open(ownerAccess(), {
      ...client.transport,
      send(bytes: Uint8Array) {
        messages.push(bytes.length);
        return client.transport.send(bytes);
      },
    });
    send(channel, {
      kind: "mount",
      mountId: 1,
      visible: true,
      reference: reference("t1"),
    });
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
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "Date", "performance"],
  });
  try {
    const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
    const until = async (check: () => boolean) => {
      for (let index = 0; index < 500 && !check(); index += 1) await turn();
      return check();
    };
    const flood = Array.from(
      {
        length: 200,
      },
      () => new Uint8Array(100).fill(0x2e),
    );
    const { channels } = fakeCore(
      {
        t1: [],
        t2: flood,
      },
      undefined,
      undefined,
      turn,
      true,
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
    expect(await until(() => client.records.some((record) => record.kind === "control"))).toBe(
      true,
    );
    send(channel, {
      kind: "take",
      mountId: 1,
      takeId: 1,
      cols: 80,
      rows: 24,
    });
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
  const { channels } = fakeCore({
    t1: [Uint8Array.of(0x41)],
  });
  const client = peer();
  const access = ownerAccess();
  const channel = channels.open(access, client.transport);
  send(channel, {
    kind: "mount",
    mountId: 1,
    visible: true,
    reference: reference("t1"),
  });
  await expect.poll(() => client.output(1)).toBe("41");
  send(channel, {
    kind: "unmount",
    mountId: 1,
  });
  // Unmount runs in the mount queue microtask, queuing its reply in the current batch; the channel ends before the current turn finishes.
  for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
  access.end();
  expect(client.records.slice(-2)).toEqual([
    {
      kind: "unmounted",
      mountId: 1,
      reason: "unmounted",
    },
    {
      kind: "end",
      reason: client.ended[0],
    },
  ]);
});
test("没有声明流量上限（本机）：输出照常立即转发", async () => {
  const big = new Uint8Array(3 * 1024 * 1024).fill(0x41);
  const { channels } = fakeCore({
    t1: [big],
  });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(channel, {
    kind: "mount",
    mountId: 1,
    visible: true,
    reference: reference("t1"),
  });
  await expect.poll(() => client.output(1).length).toBe(big.length * 2);
});
test("接管+RESIZE 一条记录：回执带 takeId 与新代次，之后的输入按顺序写进 core；旧代次的输入不写", async () => {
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
    takeId: 7,
    cols: 100,
    rows: 30,
  });
  await expect
    .poll(() => client.records.find((record) => record.kind === "control" && record.takeId === 7))
    .toMatchObject({
      take: "taken",
      owner: "self",
    });
  const taken = client.records.find((record) => record.kind === "control" && record.takeId === 7);
  if (taken?.kind !== "control") throw new Error("没有接管回执。");
  expect(taken.epoch).toBeGreaterThan(1);
  send(
    channel,
    {
      kind: "input",
      mountId: 1,
      epoch: taken.epoch,
      seq: 1,
      data: Uint8Array.of(0x61),
    },
    {
      kind: "input",
      mountId: 1,
      epoch: 1,
      seq: 2,
      data: Uint8Array.of(0x78),
    },
    {
      kind: "input",
      mountId: 1,
      epoch: taken.epoch,
      seq: 3,
      data: Uint8Array.of(0x62, 0x0d),
    },
    {
      kind: "resize",
      mountId: 1,
      epoch: taken.epoch,
      cols: 90,
      rows: 20,
    },
  );
  await expect
    .poll(() => written.map(({ command }) => command))
    .toEqual(["resize 100x30", "data 61", "data 620d", "resize 90x20"]);
  // Every input has a receipt (SIGO-300): the stale-epoch one is rejected with a reason instead of resending control state and making the client guess.
  expect(client.records.filter((record) => record.kind === "input_receipt")).toEqual([
    {
      kind: "input_receipt",
      mountId: 1,
      seq: 1,
      result: "accepted",
    },
    {
      kind: "input_receipt",
      mountId: 1,
      seq: 2,
      result: "rejected",
      reason: "stale_epoch",
    },
    {
      kind: "input_receipt",
      mountId: 1,
      seq: 3,
      result: "accepted",
    },
  ]);
});
test("输入回执：没接管时 not_held，挂载已卸载时 unmounted；被拒的输入不再重发控制状态", async () => {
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
  const controls = () => client.records.filter((record) => record.kind === "control").length;
  const before = controls();
  send(channel, {
    kind: "input",
    mountId: 1,
    epoch: 1,
    seq: 4,
    data: Uint8Array.of(0x61),
  });
  await expect
    .poll(() => client.records.at(-1))
    .toEqual({
      kind: "input_receipt",
      mountId: 1,
      seq: 4,
      result: "rejected",
      reason: "not_held",
    });
  send(
    channel,
    {
      kind: "unmount",
      mountId: 1,
    },
    {
      kind: "input",
      mountId: 1,
      epoch: 1,
      seq: 5,
      data: Uint8Array.of(0x62),
    },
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
  const { channels, written, hold, release } = fakeCore({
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
  await expect
    .poll(() => client.records.filter((record) => record.kind === "control").length)
    .toBe(2);
  hold("t1");
  send(
    channel,
    {
      kind: "take",
      mountId: 1,
      takeId: 1,
      cols: 100,
      rows: 30,
    },
    {
      kind: "input",
      mountId: 1,
      epoch: 2,
      seq: 4,
      data: Uint8Array.of(0x61),
    },
    {
      kind: "take",
      mountId: 2,
      takeId: 1,
      cols: 50,
      rows: 30,
    },
  );
  // t1's takeover is still blocked in core while t2's takeover has already acknowledged.
  await expect
    .poll(() =>
      client.records.find(
        (record) => record.kind === "control" && record.mountId === 2 && record.takeId === 1,
      ),
    )
    .toMatchObject({
      take: "taken",
      owner: "self",
    });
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
