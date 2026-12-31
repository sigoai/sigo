import {
  decodeTerminalRecords,
  encodeTerminalRecord,
  TERMINAL_RECORDS_VERSION,
  type DownstreamRecord,
  type UpstreamRecord,
} from "@sigo/terminals/contract";
import { describe, expect, it, vi } from "vitest";

import { EnvironmentError, type RecordsTunnel } from "./environment/connection.ts";
import {
  ChannelClosed,
  InputRejected,
  openTerminalChannel,
  TakeRefused,
  type ChannelEvent,
} from "./terminal-channel.ts";
import { fakeEnvironmentConnection } from "./test/environment-connection.ts";

const reference = { environmentId: "env", coreId: "core", terminalId: "t1" };

/** Fake tunnel: pushes downstream record bytes on demand (including split records) and decodes/records upstream writes. */
class FakeTunnel implements RecordsTunnel {
  head: { status: number };
  sent: UpstreamRecord[] = [];
  closed = false;
  #queue: Uint8Array[] = [];
  #wake: (() => void) | undefined;
  #ended = false;

  constructor(status = 200) {
    this.head = { status };
  }

  push(...records: DownstreamRecord[]) {
    for (const record of records) this.#queue.push(encodeTerminalRecord(record));
    this.#wake?.();
  }

  pushBytes(bytes: Uint8Array) {
    this.#queue.push(bytes);
    this.#wake?.();
  }

  end() {
    this.#ended = true;
    this.#wake?.();
  }

  body: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]: () => ({
      next: async (): Promise<IteratorResult<Uint8Array>> => {
        for (;;) {
          const chunk = this.#queue.shift();
          if (chunk) return { value: chunk, done: false };
          if (this.#ended || this.closed) return { value: undefined, done: true };
          await new Promise<void>((resolve) => {
            this.#wake = resolve;
          });
        }
      },
    }),
  };

  send = vi.fn(async (message: Uint8Array) => {
    if (this.closed) throw new Error("closed");
    this.sent.push(...decodeTerminalRecords(message, "up"));
  });

  close() {
    this.closed = true;
    this.#wake?.();
  }
}

const grid = { cols: 52, rows: 30 };

function environment(...tunnels: FakeTunnel[]) {
  const open = vi.fn(async () => {
    const next = tunnels.shift();
    if (!next) throw new Error("no tunnel");
    return next;
  });
  const connection = fakeEnvironmentConnection({
    openRecords: open,
    join: vi.fn(async () => undefined),
  });
  return connection;
}

const hello: DownstreamRecord = {
  kind: "hello",
  version: TERMINAL_RECORDS_VERSION,
  maxRecordBytes: 65600,
};
const control = (
  owner: "none" | "self",
  epoch: number,
  takeId = 0,
  take: "none" | "taken" | "conflict" | "unavailable" = "none",
): DownstreamRecord => ({
  kind: "control",
  mountId: 1,
  epoch,
  takeId,
  take,
  ...(take === "taken" && { grid: { cols: 40, rows: 12 } }),
  owner,
  viewers: [],
});

describe("openTerminalChannel", () => {
  it.each([
    [TERMINAL_RECORDS_VERSION - 1, "update_daemon"],
    [TERMINAL_RECORDS_VERSION + 1, "update_client"],
  ] as const)("refuses records revision %i with %s", async (version, action) => {
    const tunnel = new FakeTunnel();
    tunnel.push({ kind: "hello", version, maxRecordBytes: 65600 });
    await expect(
      openTerminalChannel(environment(tunnel), reference, grid, true, new AbortController().signal),
    ).rejects.toMatchObject({ action });
    expect(tunnel.sent).toEqual([]);
    expect(tunnel.closed).toBe(true);
  });

  it("closes a tunnel that arrives after the viewer has been cancelled", async () => {
    const tunnel = new FakeTunnel();
    tunnel.push(hello);
    const controller = new AbortController();
    const opening = openTerminalChannel(
      environment(tunnel),
      reference,
      grid,
      true,
      controller.signal,
    );
    controller.abort(new Error("Viewer closed"));
    await expect(opening).rejects.toThrow("Viewer closed");
    expect(tunnel.closed).toBe(true);
    expect(tunnel.sent).toEqual([]);
  });

  it("settles a take on disconnect even if the tunnel never finishes writing", async () => {
    const tunnel = new FakeTunnel();
    tunnel.push(hello);
    const controller = new AbortController();
    const channel = await openTerminalChannel(
      environment(tunnel),
      reference,
      grid,
      true,
      controller.signal,
    );
    const pending = Promise.withResolvers<void>();
    tunnel.send.mockReturnValueOnce(pending.promise);
    const rejected = vi.fn();
    void channel.take(grid).catch(rejected);
    controller.abort();
    try {
      await vi.waitFor(() => expect(rejected).toHaveBeenCalledOnce(), { timeout: 500 });
      expect(tunnel.closed).toBe(true);
    } finally {
      pending.resolve();
    }
  });

  it("cancels an image while the tunnel is blocked without closing the terminal", async () => {
    const tunnel = new FakeTunnel();
    tunnel.push(hello);
    const channel = await openTerminalChannel(
      environment(tunnel),
      reference,
      grid,
      true,
      new AbortController().signal,
    );
    const write = Promise.withResolvers<void>();
    tunnel.send.mockReturnValueOnce(write.promise);
    const controller = new AbortController();
    const rejected = vi.fn();
    void channel
      .pasteImage(
        3,
        { type: "image/png", data: Uint8Array.of(1), bracketed: false },
        controller.signal,
      )
      .catch(rejected);
    controller.abort(new Error("Cancelled"));
    try {
      await vi.waitFor(() => expect(rejected).toHaveBeenCalledWith(controller.signal.reason), {
        timeout: 500,
      });
      expect(tunnel.sent.at(-1)).toEqual({ kind: "paste_cancel", mountId: 1, pasteId: 1 });
      expect(tunnel.closed).toBe(false);
    } finally {
      write.resolve();
      channel.close();
    }
  });

  it("closes the tunnel and releases earlier receipts if a write throws synchronously", async () => {
    const tunnel = new FakeTunnel();
    tunnel.push(hello);
    const channel = await openTerminalChannel(
      environment(tunnel),
      reference,
      grid,
      true,
      new AbortController().signal,
    );
    const take = channel.take(grid);
    const rejected = vi.fn();
    void take.catch(rejected);
    tunnel.send.mockImplementationOnce(() => {
      throw new Error("Stream closed");
    });
    try {
      await expect(channel.input(1, Uint8Array.of(65))).rejects.toThrow("Stream closed");
      expect(tunnel.closed).toBe(true);
      await vi.waitFor(() => expect(rejected).toHaveBeenCalledOnce(), { timeout: 500 });
    } finally {
      channel.close();
    }
  });

  it("releases superseded take waiters when the latest receipt arrives first", async () => {
    const tunnel = new FakeTunnel();
    tunnel.push(hello);
    const channel = await openTerminalChannel(
      environment(tunnel),
      reference,
      grid,
      true,
      new AbortController().signal,
    );
    const events = channel.events;
    const earlier = channel.take(grid);
    const latest = channel.take({ cols: 40, rows: 12 });
    tunnel.push(control("self", 2, 2, "taken"), control("none", 1, 1, "conflict"), {
      kind: "moved",
      mountId: 1,
      seq: 0,
      cols: 40,
      rows: 12,
    });
    await events.next();
    await expect(latest).resolves.toMatchObject({ owner: "self", epoch: 2 });
    await expect(earlier).rejects.toBeInstanceOf(TakeRefused);
    await events.next();
    await expect(events.next()).resolves.toMatchObject({ value: { kind: "moved" } });
    await events.return(undefined);
  });

  it("requests retained history and delivers control, size, and raw output in order", async () => {
    const tunnel = new FakeTunnel();
    tunnel.push(hello);
    const channel = await openTerminalChannel(
      environment(tunnel),
      reference,
      grid,
      true,
      new AbortController().signal,
    );
    expect(tunnel.sent).toEqual([
      {
        kind: "mount",
        mountId: 1,
        clientInstance: expect.stringMatching(/^[0-9a-f]{32}$/u),
        visible: true,
        reference,
        grid,
        resume: {},
      },
    ]);

    const output = encodeTerminalRecord({
      kind: "output",
      mountId: 1,
      data: Uint8Array.of(104, 105),
    });
    tunnel.push({ kind: "mounted", mountId: 1 }, control("none", 1), {
      kind: "size",
      mountId: 1,
      cols: 80,
      rows: 24,
    });
    // A single record split across two chunks by the tunnel is still reassembled.
    tunnel.pushBytes(output.subarray(0, 5));
    tunnel.pushBytes(output.subarray(5));
    tunnel.push({ kind: "end", reason: "session_ended" });

    const events = [];
    let result = await channel.events.next();
    while (!result.done) {
      events.push(result.value);
      result = await channel.events.next();
    }
    expect(events).toEqual([
      { kind: "control", owner: "none", epoch: 1, viewers: [] },
      { kind: "resize", cols: 80, rows: 24 },
      { kind: "data", data: Uint8Array.of(104, 105) },
    ]);
    expect(result.value).toBe("session_ended");
    expect(tunnel.closed).toBe(true);
  });

  it("接管按 takeId 对账：taken 兑现新代次，conflict 以 TakeRefused 拒绝", async () => {
    const tunnel = new FakeTunnel();
    tunnel.push(hello);
    const channel = await openTerminalChannel(
      environment(tunnel),
      reference,
      grid,
      true,
      new AbortController().signal,
    );
    const events: ChannelEvent[] = [];
    const reading = (async () => {
      for await (const event of channel.events) events.push(event);
    })();
    const taken = channel.take({ cols: 40, rows: 12 });
    await vi.waitFor(() =>
      expect(tunnel.sent.at(-1)).toEqual({
        kind: "take",
        mountId: 1,
        takeId: 1,
        cols: 40,
        rows: 12,
      }),
    );
    tunnel.push(control("none", 1), control("self", 2, 1, "taken"));
    await expect(taken).resolves.toEqual({
      owner: "self",
      epoch: 2,
      grid: { cols: 40, rows: 12 },
      viewers: [],
    });

    const refused = channel.take({ cols: 40, rows: 12 });
    await vi.waitFor(() => expect(tunnel.sent.at(-1)).toMatchObject({ takeId: 2 }));
    tunnel.push(control("none", 3, 2, "conflict"));
    await expect(refused).rejects.toEqual(new TakeRefused("conflict"));

    const sent = channel.input(2, new TextEncoder().encode("中文\r"));
    await vi.waitFor(() => expect(tunnel.sent.at(-1)).toMatchObject({ kind: "input", seq: 1 }));
    tunnel.push({ kind: "input_receipt", mountId: 1, seq: 1, result: "accepted" });
    await sent;
    await channel.resize(2, { cols: 50, rows: 10 });
    expect(tunnel.sent.slice(-2)).toEqual([
      { kind: "input", mountId: 1, epoch: 2, seq: 1, data: new TextEncoder().encode("中文\r") },
      { kind: "resize", mountId: 1, epoch: 2, seq: 1, cols: 50, rows: 10 },
    ]);
    // Only a size that follows the last resize says that something else moved the PTY.
    tunnel.push(
      { kind: "moved", mountId: 1, seq: 0, cols: 72, rows: 22 },
      { kind: "moved", mountId: 1, seq: 1, cols: 71, rows: 21 },
    );
    await vi.waitFor(() =>
      expect(events.filter(({ kind }) => kind === "moved")).toEqual([
        { kind: "moved", cols: 71, rows: 21 },
      ]),
    );
    channel.close();
    await reading;
  });

  it("输入等回执（SIGO-300）：全部切片写入才兑现；任一片被拒以 InputRejected 带原因拒绝；通道关闭时 ChannelClosed", async () => {
    const tunnel = new FakeTunnel();
    tunnel.push(hello);
    const channel = await openTerminalChannel(
      environment(tunnel),
      reference,
      grid,
      true,
      new AbortController().signal,
    );
    const reading = (async () => {
      for await (const _event of channel.events);
    })();
    const long = channel.input(3, new Uint8Array(64 * 1024 + 1).fill(0x61));
    await vi.waitFor(() => expect(tunnel.sent.filter((r) => r.kind === "input")).toHaveLength(2));
    let settled = false;
    void long.then(() => (settled = true));
    tunnel.push({ kind: "input_receipt", mountId: 1, seq: 1, result: "accepted" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    tunnel.push({ kind: "input_receipt", mountId: 1, seq: 2, result: "accepted" });
    await long;

    const stale = channel.input(3, Uint8Array.of(0x62));
    await vi.waitFor(() => expect(tunnel.sent.at(-1)).toMatchObject({ kind: "input", seq: 3 }));
    tunnel.push({
      kind: "input_receipt",
      mountId: 1,
      seq: 3,
      result: "rejected",
      reason: "stale_epoch",
    });
    await expect(stale).rejects.toEqual(new InputRejected("stale_epoch"));

    const pending = channel.input(3, Uint8Array.of(0x63));
    await vi.waitFor(() => expect(tunnel.sent.at(-1)).toMatchObject({ kind: "input", seq: 4 }));
    channel.close();
    await expect(pending).rejects.toBeInstanceOf(ChannelClosed);
    await reading;
  });

  it("sends pre-chunked input as one record per chunk and resolves after every chunk is accepted", async () => {
    const tunnel = new FakeTunnel();
    tunnel.push(hello);
    const channel = await openTerminalChannel(
      environment(tunnel),
      reference,
      grid,
      true,
      new AbortController().signal,
    );
    const reading = (async () => {
      for await (const _event of channel.events);
    })();
    const chunks = [
      new TextEncoder().encode("\x1b[200~中"),
      new TextEncoder().encode("\x1b[201~\r"),
    ];
    const sent = channel.input(4, chunks);
    await vi.waitFor(() => expect(tunnel.sent.filter((r) => r.kind === "input")).toHaveLength(2));
    expect(tunnel.sent.filter((r) => r.kind === "input")).toEqual([
      { kind: "input", mountId: 1, epoch: 4, seq: 1, data: chunks[0] },
      { kind: "input", mountId: 1, epoch: 4, seq: 2, data: chunks[1] },
    ]);
    let settled = false;
    void sent.then(() => (settled = true));
    tunnel.push({ kind: "input_receipt", mountId: 1, seq: 1, result: "accepted" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    tunnel.push({ kind: "input_receipt", mountId: 1, seq: 2, result: "accepted" });
    await sent;
    channel.close();
    await reading;
  });

  it("终端失效按 404 抛出；通道关闭时等回执的接管被拒", async () => {
    const tunnel = new FakeTunnel();
    tunnel.push(hello);
    const channel = await openTerminalChannel(
      environment(tunnel),
      reference,
      grid,
      false,
      new AbortController().signal,
    );
    const take = channel.take({ cols: 10, rows: 5 });
    await vi.waitFor(() => expect(tunnel.sent).toHaveLength(2));
    tunnel.push({ kind: "unmounted", mountId: 1, reason: "terminal_unavailable" });
    await expect(channel.events.next()).rejects.toEqual(new EnvironmentError(404));
    await expect(take).rejects.toBeInstanceOf(ChannelClosed);
  });

  it("resets a refused records stream without reopening it or rejoining", async () => {
    const refused = new FakeTunnel(502);
    const connection = environment(refused, new FakeTunnel());
    await expect(
      openTerminalChannel(connection, reference, grid, true, new AbortController().signal),
    ).rejects.toEqual(new EnvironmentError(502));
    expect(refused.closed).toBe(true);
    expect(connection.openRecords).toHaveBeenCalledTimes(1);
    expect(connection.join).not.toHaveBeenCalled();
  });

  it("图片按 32 KiB 切片带代次发出，等 paste 结果；中止时发取消", async () => {
    const tunnel = new FakeTunnel();
    tunnel.push(hello);
    const channel = await openTerminalChannel(
      environment(tunnel),
      reference,
      grid,
      true,
      new AbortController().signal,
    );
    const reading = (async () => {
      for await (const _event of channel.events);
    })();
    const data = new Uint8Array(40 * 1024).fill(7);
    const pasted = channel.pasteImage(
      3,
      { type: "image/png", data, bracketed: true },
      new AbortController().signal,
    );
    await vi.waitFor(() => expect(tunnel.sent).toHaveLength(3));
    expect(
      tunnel.sent
        .slice(1)
        .map(
          (record) =>
            record.kind === "image" && [record.offset, record.last, record.epoch, record.seq],
        ),
    ).toEqual([
      [0, false, 3, 1],
      [32 * 1024, true, 3, 2],
    ]);
    // Both travel in one message: the stream takes one for each round trip.
    expect(tunnel.send).toHaveBeenCalledTimes(2);
    tunnel.push({ kind: "paste", mountId: 1, pasteId: 1, result: "done" });
    await expect(pasted).resolves.toBe("done");

    const abort = new AbortController();
    const cancelled = channel.pasteImage(
      3,
      { type: "image/png", data: Uint8Array.of(1), bracketed: false },
      abort.signal,
    );
    await vi.waitFor(() => expect(tunnel.sent).toHaveLength(4));
    abort.abort();
    await expect(cancelled).rejects.toBeDefined();
    await vi.waitFor(() =>
      expect(tunnel.sent.at(-1)).toEqual({ kind: "paste_cancel", mountId: 1, pasteId: 2 }),
    );
    channel.close();
    await reading;
  });

  it("图片分片被拒（代次过期）：以 InputRejected 拒绝，不等 paste 结果", async () => {
    const tunnel = new FakeTunnel();
    tunnel.push(hello);
    const channel = await openTerminalChannel(
      environment(tunnel),
      reference,
      grid,
      true,
      new AbortController().signal,
    );
    const reading = (async () => {
      for await (const _event of channel.events);
    })();
    const pasted = channel.pasteImage(
      3,
      { type: "image/png", data: Uint8Array.of(1, 2), bracketed: false },
      new AbortController().signal,
    );
    await vi.waitFor(() => expect(tunnel.sent).toHaveLength(2));
    tunnel.push({
      kind: "input_receipt",
      mountId: 1,
      seq: 1,
      result: "rejected",
      reason: "stale_epoch",
    });
    await expect(pasted).rejects.toEqual(new InputRejected("stale_epoch"));
    channel.close();
    await reading;
  });
});
