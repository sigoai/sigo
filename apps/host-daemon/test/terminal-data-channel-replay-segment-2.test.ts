import { rmSync } from "node:fs";

import { TERMINAL_RECORDS_VERSION } from "@sigo/terminals/contract";
import { afterEach, expect, test, vi } from "vitest";

import {
  roots,
  fakeCore,
  ownerAccess,
  peer,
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

test("a reconnect replays only missing bytes without attaching another core observer", async () => {
  const { channels, echo, history } = fakeCore({
    t1: [Uint8Array.of(0x41)],
  });
  const access = ownerAccess();
  const first = peer();
  const channel = channels.open(access, first.transport);
  send(channel, {
    kind: "mount",
    mountId: 1,
    visible: true,
    reference: reference("t1"),
    resume: {},
  });
  await expect.poll(() => first.output(1)).toBe("41");
  const started = first.records.find((record) => record.kind === "resume_started");
  if (!started || started.kind !== "resume_started") throw new Error("Missing stream cursor");
  channel.close();
  try {
    echo("t1", Uint8Array.of(0x42, 0x43));
    const second = peer();
    const reopened = channels.open(access, second.transport);
    send(reopened, {
      kind: "mount",
      mountId: 2,
      visible: true,
      reference: reference("t1"),
      resume: {
        cursor: {
          id: started.id,
          offset: 1,
        },
      },
    });
    await expect.poll(() => second.output(2)).toBe("4243");
    expect(second.records).toContainEqual({
      kind: "resume_started",
      mountId: 2,
      id: started.id,
      offset: 1,
      snapshot: false,
    });
    expect(history).toEqual([
      {
        address: "t1",
        lines: 10_000,
      },
    ]);
    echo("t1", Uint8Array.of(0x44));
    await expect.poll(() => second.output(2)).toBe("424344");
    reopened.close();
    const unchanged = peer();
    const stillCurrent = channels.open(access, unchanged.transport);
    send(stillCurrent, {
      kind: "mount",
      mountId: 3,
      visible: true,
      reference: reference("t1"),
      resume: {
        cursor: {
          id: started.id,
          offset: 4,
        },
      },
    });
    await expect
      .poll(() => unchanged.records)
      .toContainEqual({
        kind: "resume_started",
        mountId: 3,
        id: started.id,
        offset: 4,
        snapshot: false,
      });
    expect(unchanged.output(3)).toBe("");
    stillCurrent.close();
  } finally {
    channels.closeAll("shutdown");
  }
});
test("an expired output window falls back to a new snapshot and refuses a guarded take", async () => {
  const { channels, echo } = fakeCore({
    t1: [Uint8Array.of(0x41)],
  });
  const access = ownerAccess();
  const first = peer();
  const channel = channels.open(access, first.transport);
  send(channel, {
    kind: "mount",
    mountId: 1,
    visible: true,
    reference: reference("t1"),
    resume: {},
  });
  await expect.poll(() => first.output(1)).toBe("41");
  const started = first.records.find((record) => record.kind === "resume_started");
  if (!started) throw new Error("Missing stream cursor");
  channel.close();
  try {
    // An independent observer confirms the bytes crossed the shared core stream.
    const witness = peer();
    const observing = channels.open(access, witness.transport);
    send(observing, {
      kind: "mount",
      mountId: 1,
      visible: true,
      reference: reference("t1"),
    });
    await expect.poll(() => witness.output(1)).toBe("41");
    const flood = new Uint8Array(320 * 1024).fill(0x42);
    echo("t1", flood);
    await expect.poll(() => witness.output(1).length).toBe(2 + flood.length * 2);
    const second = peer();
    const reopened = channels.open(access, second.transport);
    send(
      reopened,
      {
        kind: "mount",
        mountId: 2,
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
        mountId: 2,
        takeId: 1,
        cols: 80,
        rows: 24,
        resume: true,
      },
    );
    await expect.poll(() => second.output(2)).toBe("41");
    expect(second.records).toContainEqual({
      kind: "resume_started",
      mountId: 2,
      id: expect.not.stringMatching(started.id),
      offset: 0,
      snapshot: true,
    });
    expect(second.records).toContainEqual(
      expect.objectContaining({
        kind: "control",
        takeId: 1,
        take: "conflict",
      }),
    );
  } finally {
    channels.closeAll("shutdown");
  }
});
test("a resumed mount cannot flush old input after another viewer took and released control", async () => {
  const core = fakeCore({
    t1: [Uint8Array.of(0x41)],
  });
  const { channels } = core;
  const access = ownerAccess();
  const first = peer();
  const channel = channels.open(access, first.transport);
  send(channel, {
    kind: "mount",
    mountId: 1,
    visible: true,
    reference: reference("t1"),
    resume: {},
  });
  await expect.poll(() => first.output(1)).toBe("41");
  const started = first.records.find((record) => record.kind === "resume_started");
  if (!started) throw new Error("Missing stream cursor");
  channel.close();
  try {
    const other = peer();
    const competing = channels.open(
      {
        ...ownerAccess(),
        controlScopeId: "other",
      },
      other.transport,
    );
    send(
      competing,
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
        cols: 80,
        rows: 24,
      },
    );
    await expect
      .poll(() => other.records)
      .toContainEqual(
        expect.objectContaining({
          kind: "control",
          takeId: 1,
          take: "taken",
        }),
      );
    competing.close();
    const second = peer();
    const reopened = channels.open(access, second.transport);
    send(
      reopened,
      {
        kind: "mount",
        mountId: 2,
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
        mountId: 2,
        takeId: 1,
        cols: 80,
        rows: 24,
        resume: true,
      },
    );
    await expect
      .poll(() => second.records)
      .toContainEqual(
        expect.objectContaining({
          kind: "resume_started",
          id: started.id,
          snapshot: false,
        }),
      );
    await expect
      .poll(() => second.records)
      .toContainEqual(
        expect.objectContaining({
          kind: "control",
          takeId: 1,
          take: "conflict",
        }),
      );
    expect(core.written).toEqual([
      {
        address: "t1",
        command: "resize 80x24",
      },
    ]);
  } finally {
    channels.closeAll("shutdown");
  }
});
test("a full daemon restart allows a guarded resume take on the exact original PTY and refuses a replaced PTY or occupied control", async () => {
  const beforeRestart = fakeCore(
    { t1: [Uint8Array.of(0x41)] },
    undefined,
    undefined,
    undefined,
    false,
    {
      pid: 4100,
      createdMs: 700,
    },
  );
  const access = ownerAccess();
  const initialPeer = peer();
  const initialChannel = beforeRestart.channels.open(access, initialPeer.transport);
  send(initialChannel, {
    kind: "mount",
    mountId: 1,
    visible: true,
    reference: reference("t1"),
    resume: {},
  });
  await expect.poll(() => initialPeer.output(1)).toBe("41");
  const started = initialPeer.records.find((record) => record.kind === "resume_started");
  if (!started || started.kind !== "resume_started") throw new Error("Missing stream cursor");
  beforeRestart.channels.closeAll("shutdown");

  // 1. Fresh Host daemon against the exact same PTY (pid 4100, createdMs 700): snapshot=true, guarded resume take succeeds.
  const samePtyDaemon = fakeCore(
    { t1: [Uint8Array.of(0x41, 0x42)] },
    undefined,
    undefined,
    undefined,
    false,
    { pid: 4100, createdMs: 700 },
  );
  try {
    const recoveredPeer = peer();
    const recovered = samePtyDaemon.channels.open(access, recoveredPeer.transport);
    send(
      recovered,
      {
        kind: "mount",
        mountId: 2,
        visible: true,
        reference: reference("t1"),
        resume: { cursor: { id: started.id, offset: 1 } },
      },
      { kind: "take", mountId: 2, takeId: 10, cols: 80, rows: 24, resume: true },
    );
    await expect.poll(() => recoveredPeer.output(2)).toBe("4142");
    expect(recoveredPeer.records).toContainEqual(
      expect.objectContaining({ kind: "resume_started", mountId: 2, snapshot: true }),
    );
    await expect
      .poll(() => recoveredPeer.records)
      .toContainEqual(
        expect.objectContaining({ kind: "control", mountId: 2, takeId: 10, take: "taken" }),
      );
  } finally {
    samePtyDaemon.channels.closeAll("shutdown");
  }

  // 2. Fresh Host daemon where the PTY at the same address was replaced (pid changed): guarded resume take is refused.
  const replacedPtyDaemon = fakeCore(
    { t1: [Uint8Array.of(0x43)] },
    undefined,
    undefined,
    undefined,
    false,
    { pid: 9999, createdMs: 800 },
  );
  try {
    const replacedPeer = peer();
    const replaced = replacedPtyDaemon.channels.open(access, replacedPeer.transport);
    send(
      replaced,
      {
        kind: "mount",
        mountId: 3,
        visible: true,
        reference: reference("t1"),
        resume: { cursor: { id: started.id, offset: 1 } },
      },
      { kind: "take", mountId: 3, takeId: 11, cols: 80, rows: 24, resume: true },
    );
    await expect
      .poll(() => replacedPeer.records)
      .toContainEqual(
        expect.objectContaining({ kind: "control", mountId: 3, takeId: 11, take: "conflict" }),
      );
    expect(replacedPtyDaemon.written).toEqual([]);
  } finally {
    replacedPtyDaemon.channels.closeAll("shutdown");
  }

  // 3. Fresh Host daemon on the same PTY where another client already took and released control: guarded resume take is refused.
  const contestedDaemon = fakeCore(
    { t1: [Uint8Array.of(0x41)] },
    undefined,
    undefined,
    undefined,
    false,
    { pid: 4100, createdMs: 700 },
  );
  try {
    const otherPeer = peer();
    const otherChannel = contestedDaemon.channels.open(
      { ...ownerAccess(), controlScopeId: "other-device" },
      otherPeer.transport,
    );
    send(
      otherChannel,
      { kind: "mount", mountId: 1, visible: true, reference: reference("t1") },
      { kind: "take", mountId: 1, takeId: 1, cols: 80, rows: 24 },
    );
    await expect
      .poll(() => otherPeer.records)
      .toContainEqual(expect.objectContaining({ kind: "control", takeId: 1, take: "taken" }));
    otherChannel.close();

    const latePeer = peer();
    const lateChannel = contestedDaemon.channels.open(access, latePeer.transport);
    send(
      lateChannel,
      {
        kind: "mount",
        mountId: 4,
        visible: true,
        reference: reference("t1"),
        resume: { cursor: { id: started.id, offset: 1 } },
      },
      { kind: "take", mountId: 4, takeId: 12, cols: 80, rows: 24, resume: true },
    );
    await expect
      .poll(() => latePeer.records)
      .toContainEqual(
        expect.objectContaining({ kind: "control", mountId: 4, takeId: 12, take: "conflict" }),
      );
  } finally {
    contestedDaemon.channels.closeAll("shutdown");
  }
});
test("一条通道挂两个终端：各自先 mounted、控制与尺寸，再收到 core 的原始字节，互不串流", async () => {
  const { channels } = fakeCore({
    t1: [Uint8Array.of(0x00, 0xff, 0x1b), Uint8Array.of(0x41)],
    t2: [new TextEncoder().encode("中文")],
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
      visible: false,
      reference: reference("t2"),
    },
  );
  await expect
    .poll(() => [client.output(1), client.output(2)])
    .toEqual(["00ff1b41", "e4b8ade69687"]);
  expect(client.records[0]).toEqual({
    kind: "hello",
    version: TERMINAL_RECORDS_VERSION,
    maxRecordBytes: 65600,
  });
  for (const mountId of [1, 2]) {
    const own = client.records.filter(
      (record) => "mountId" in record && record.mountId === mountId,
    );
    expect(own.slice(0, 3)).toEqual([
      {
        kind: "mounted",
        mountId,
      },
      expect.objectContaining({
        kind: "control",
        mountId,
        epoch: 1,
        owner: "none",
        takeId: 0,
      }),
      {
        kind: "size",
        mountId,
        cols: 80,
        rows: 24,
      },
    ]);
  }
});
test("挂载重放的历史按本地档位：可见挂载 10000 行，后台挂载 2000 行；只要当前屏幕的挂载（手机）不带历史", async () => {
  const { channels, history } = fakeCore({
    t1: [Uint8Array.of(0x41)],
    t2: [Uint8Array.of(0x42)],
    t3: [Uint8Array.of(0x43)],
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
      visible: false,
      reference: reference("t2"),
    },
    {
      kind: "mount",
      mountId: 3,
      visible: true,
      reference: reference("t3"),
      screenOnly: true,
    },
  );
  await expect
    .poll(() => [client.output(1), client.output(2), client.output(3)])
    .toEqual(["41", "42", "43"]);
  expect(history).toEqual([
    {
      address: "t1",
      lines: 10_000,
    },
    {
      address: "t2",
      lines: 2000,
    },
    {
      address: "t3",
      lines: undefined,
    },
  ]);
});
test("the Host daemon honors the output rate limit while preserving all bytes in order", async () => {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout"],
  });
  try {
    const chunk = (byte: number) => new Uint8Array(1000).fill(byte);
    const { channels } = fakeCore({
      t1: [chunk(0x61), chunk(0x62), chunk(0x63)],
      t2: [chunk(0x64)],
    });
    const client = peer();
    const channel = channels.open(ownerAccess(), client.transport);
    send(
      channel,
      {
        kind: "budget",
        bytesPerSecond: 1000,
      },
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
        reference: reference("t2"),
      },
    );
    const delivered = () =>
      client.records.reduce(
        (total, record) => total + (record.kind === "output" ? record.data.length : 0),
        0,
      );
    // Downstream records flush in a batch at the end of this event-loop turn (setImmediate is not controlled by fake timers): advance clock then wait one turn.
    const advance = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      await new Promise((resolve) => setImmediate(resolve));
    };
    await advance(10);
    // First second's budget: 1000 bytes.
    expect(delivered()).toBe(1000);
    await advance(1000);
    expect(delivered()).toBe(2000);
    await advance(2000);
    expect(delivered()).toBe(4000);
    expect(client.output(1)).toBe(
      Buffer.concat([chunk(0x61), chunk(0x62), chunk(0x63)]).toString("hex"),
    );
    expect(client.output(2)).toBe(Buffer.from(chunk(0x64)).toString("hex"));
  } finally {
    vi.useRealTimers();
  }
});
