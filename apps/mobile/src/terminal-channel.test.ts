import {
  decodeTerminalRecords,
  encodeTerminalRecord,
  type DownstreamRecord,
  type UpstreamRecord,
} from "@sigo/terminals/contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  EnvironmentError,
  type DeviceSigner,
  type EnvironmentConnection,
  type RecordsTunnel,
} from "./environment/connection.ts";
import { proveDevice } from "./environment/join.ts";
import {
  ChannelClosed,
  InputRejected,
  openTerminalChannel,
  TakeRefused,
} from "./terminal-channel.ts";

vi.mock("./environment/join.ts", () => ({
  proveDevice: vi.fn(async () => ({ challenge: "c", key: "k", signature: "s" })),
}));

const reference = { environmentId: "env", coreId: "core", address: "t1" };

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

function environment(...tunnels: FakeTunnel[]) {
  const open = vi.fn(async () => {
    const next = tunnels.shift();
    if (!next) throw new Error("no tunnel");
    return next;
  });
  const connection: EnvironmentConnection = {
    id: "env",
    post: vi.fn(),
    // Signing key is only passed to the mocked proveDevice, so its contents do not matter.
    device: vi.fn(async () => ({}) as DeviceSigner),
    join: vi.fn(async () => undefined),
    openRecords: open,
    lease: () => ({ session: null, post: connection.post, openRecords: open }),
  };
  return connection;
}

const hello: DownstreamRecord = { kind: "hello", version: 1, maxRecordBytes: 65600 };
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
  owner,
  viewers: [],
});

describe("openTerminalChannel", () => {
  beforeEach(() => vi.mocked(proveDevice).mockClear());

  it("requests retained history and delivers control, size, and raw output in order", async () => {
    const tunnel = new FakeTunnel();
    tunnel.push(hello);
    const channel = await openTerminalChannel(
      environment(tunnel),
      reference,
      true,
      new AbortController().signal,
    );
    expect(tunnel.sent).toEqual([{ kind: "mount", mountId: 1, visible: true, reference }]);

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
      true,
      new AbortController().signal,
    );
    const reading = (async () => {
      for await (const _event of channel.events);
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
    await expect(taken).resolves.toEqual({ owner: "self", epoch: 2, viewers: [] });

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
      { kind: "resize", mountId: 1, epoch: 2, cols: 50, rows: 10 },
    ]);
    channel.close();
    await reading;
  });

  it("输入等回执（SIGO-300）：全部切片写入才兑现；任一片被拒以 InputRejected 带原因拒绝；通道关闭时 ChannelClosed", async () => {
    const tunnel = new FakeTunnel();
    tunnel.push(hello);
    const channel = await openTerminalChannel(
      environment(tunnel),
      reference,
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
      false,
      new AbortController().signal,
    );
    const take = channel.take({ cols: 10, rows: 5 });
    await vi.waitFor(() => expect(tunnel.sent).toHaveLength(2));
    tunnel.push({ kind: "unmounted", mountId: 1, reason: "terminal_unavailable" });
    await expect(channel.events.next()).rejects.toEqual(new EnvironmentError(404));
    await expect(take).rejects.toBeInstanceOf(ChannelClosed);
  });

  it("挑战因没有会话被拒（冷启动）时先接入环境再打开", async () => {
    const accepted = new FakeTunnel();
    accepted.push(hello);
    const env = environment(accepted);
    vi.mocked(proveDevice).mockRejectedValueOnce(new EnvironmentError(401));
    await openTerminalChannel(env, reference, true, new AbortController().signal);
    expect(env.join).toHaveBeenCalledTimes(1);
    expect(proveDevice).toHaveBeenCalledTimes(2);
  });

  it("接不上本机数据通道时先接入环境（带上被拒的会话租约）再重试一次；仍接不上按状态抛错", async () => {
    const refused = new FakeTunnel(502);
    const accepted = new FakeTunnel();
    accepted.push(hello);
    const env = environment(refused, accepted);
    await openTerminalChannel(env, reference, true, new AbortController().signal);
    expect(env.join).toHaveBeenCalledTimes(1);
    expect(refused.closed).toBe(true);

    expect(vi.mocked(env.join).mock.calls[0]?.[1]).toBeDefined();

    const env2 = environment(new FakeTunnel(502), new FakeTunnel(403), new FakeTunnel(200));
    await expect(
      openTerminalChannel(env2, reference, true, new AbortController().signal),
    ).rejects.toEqual(new EnvironmentError(403));
    expect(env2.join).toHaveBeenCalledTimes(1);
  });

  it("图片按 32 KiB 切片带代次发出，等 paste 结果；中止时发取消", async () => {
    const tunnel = new FakeTunnel();
    tunnel.push(hello);
    const channel = await openTerminalChannel(
      environment(tunnel),
      reference,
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
