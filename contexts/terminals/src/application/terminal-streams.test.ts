import type { CoreObservationRoute } from "@sigo/environment/server";
import { describe, expect, test } from "vitest";

import type { TerminalReference } from "../contract.ts";
import { TerminalStreamLost, TerminalUnavailable } from "../infrastructure/core-directory.ts";
import {
  TerminalStreams,
  type TerminalChannelOpener,
  type TerminalSizeEvent,
  type TerminalStreamCommand,
  type TerminalStreamEvent,
} from "./terminal-streams.ts";

// ADR-0049 decision 8: one underlying `terminal.attach` channel per terminal, fanned out to every observer.
// The fake opener behaves like herdr-core as probed on an isolated core: every attach starts with a full-screen
// snapshot, observe channels push RESIZE first, active channels carry raw output but never RESIZE notifications.

const REFERENCE: TerminalReference = { environmentId: "env-1", coreId: "core-1", terminalId: "t1" };
const QUIET_MS = 5;
const GRID_80 = { cols: 80, rows: 24 };

type Grid = { cols: number; rows: number };

class FakeChannel {
  readonly id: number;
  readonly mode: "observe" | "active";
  readonly grid: Grid | undefined;
  readonly history: number | undefined;
  readonly sent: TerminalStreamCommand[] = [];
  closed = false;
  readonly #queue: TerminalStreamEvent[] = [];
  #wake: (() => void) | undefined;
  #ended = false;
  #error: unknown;

  readonly #log: string[];

  constructor(
    log: string[],
    id: number,
    mode: "observe" | "active",
    grid?: Grid,
    history?: number,
  ) {
    this.#log = log;
    log.push(`open ${id} ${mode}${grid ? ` ${grid.cols}x${grid.rows}` : ""}`);
    this.id = id;
    this.mode = mode;
    this.grid = grid;
    this.history = history;
    if (mode === "observe") this.#queue.push({ kind: "resize", cols: 200, rows: 120 });
    this.#queue.push(text(`snap${id}`));
  }

  push(event: TerminalStreamEvent) {
    this.#queue.push(event);
    this.#wake?.();
  }

  end(error?: unknown) {
    this.#ended = true;
    this.#error = error;
    this.#wake?.();
  }

  async *events(signal: AbortSignal): AsyncGenerator<TerminalStreamEvent> {
    const onAbort = () => {
      this.#close();
      this.#wake?.();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      for (;;) {
        if (this.closed) return;
        const next = this.#queue.shift();
        if (next) {
          yield next;
          continue;
        }
        if (this.#ended) {
          if (this.#error) throw this.#error;
          return;
        }
        await new Promise<void>((resolve) => (this.#wake = resolve));
      }
    } finally {
      this.#close();
      signal.removeEventListener("abort", onAbort);
    }
  }

  #close() {
    if (this.closed) return;
    this.closed = true;
    this.#log.push(`close ${this.id}`);
  }
}

function text(value: string): TerminalStreamEvent {
  return { kind: "data", data: new TextEncoder().encode(value) };
}

function fakeCore() {
  const opened: FakeChannel[] = [];
  const log: string[] = [];
  const opener: TerminalChannelOpener = {
    observe(_reference, signal, _onRoute, history) {
      const channel = new FakeChannel(log, opened.length + 1, "observe", undefined, history);
      opened.push(channel);
      return channel.events(signal);
    },
    async active(_reference, grid, signal, _onRoute, history) {
      const channel = new FakeChannel(log, opened.length + 1, "active", grid, history);
      opened.push(channel);
      return {
        send: (command) => {
          if (channel.closed) return false;
          channel.sent.push(command);
          return true;
        },
        events: channel.events(signal),
      };
    },
  };
  return {
    opener,
    opened,
    log,
    live: () => opened.filter((channel) => !channel.closed),
  };
}

/** Collects decoded output and grids an observer receives. */
function observe(streams: TerminalStreams, history?: number) {
  const controller = new AbortController();
  const received: string[] = [];
  const grids: string[] = [];
  const routes: CoreObservationRoute[] = [];
  const done = (async () => {
    for await (const event of streams.observe(
      REFERENCE,
      controller.signal,
      (route) => routes.push(route),
      history === undefined ? {} : { history },
    )) {
      if (event.kind === "data") received.push(new TextDecoder().decode(event.data));
      else grids.push(`${event.cols}x${event.rows}`);
    }
  })();
  return { controller, received, grids, routes, done };
}

describe("TerminalStreams single underlying stream", () => {
  test("fans one observe channel out to every observer of the terminal", async () => {
    const core = fakeCore();
    const streams = new TerminalStreams(core.opener, { quietMs: QUIET_MS });
    const first = observe(streams, 10_000);
    await expect.poll(() => first.received).toEqual(["snap1"]);
    core.opened[0].push(text("a"));
    await expect.poll(() => first.received).toEqual(["snap1", "a"]);
    expect(core.opened[0].history).toBe(10_000);
    expect(first.grids).toEqual(["200x120"]);

    first.controller.abort();
    await first.done;
    expect(core.live()).toEqual([]);
  });

  test("a late observer gets its own snapshot and then joins the shared channel without loss or repeats", async () => {
    const core = fakeCore();
    const streams = new TerminalStreams(core.opener, { quietMs: QUIET_MS });
    const first = observe(streams, 2_000);
    await expect.poll(() => first.received).toEqual(["snap1"]);

    const second = observe(streams, 10_000);
    await expect.poll(() => core.opened.length).toBe(2);
    expect(core.opened[1].history).toBe(10_000);
    // Core fans the same PTY output to both channels while they overlap.
    core.opened[0].push(text("b"));
    core.opened[1].push(text("b"));
    await expect.poll(() => second.received).toEqual(["snap2", "b"]);
    await expect.poll(() => core.live().map(({ id }) => id)).toEqual([1]);
    expect(streams.channelCount(REFERENCE)).toBe(1);

    core.opened[0].push(text("c"));
    await expect.poll(() => first.received).toEqual(["snap1", "b", "c"]);
    await expect.poll(() => second.received).toEqual(["snap2", "b", "c"]);
    expect(first.grids).toEqual(["200x120"]);

    first.controller.abort();
    second.controller.abort();
    await Promise.all([first.done, second.done]);
    expect(core.live()).toEqual([]);
  });

  test("leases switch the single channel make-before-break through presize, take, preemption, and release", async () => {
    const core = fakeCore();
    const streams = new TerminalStreams(core.opener, { quietMs: QUIET_MS });
    const desktop = observe(streams);
    const phone = observe(streams);
    await expect.poll(() => phone.received).toEqual(["snap1"]);
    expect(core.opened).toHaveLength(1);

    // Background presize: the active channel attaches at the pane grid before the observe channel closes.
    const presize = new AbortController();
    const presized = await streams.acquire(REFERENCE, { cols: 100, rows: 30 }, presize.signal);
    await expect
      .poll(() => core.log)
      .toEqual(["open 1 observe", "open 2 active 100x30", "close 1"]);
    await expect.poll(() => desktop.grids).toEqual(["200x120", "100x30"]);
    core.opened[1].push(text("p"));
    await expect.poll(() => desktop.received).toEqual(["snap1", "p"]);
    await expect.poll(() => phone.received).toEqual(["snap1", "p"]);
    expect(presized.send({ kind: "resize", cols: 110, rows: 33 })).toBe(true);
    expect(core.opened[1].sent).toEqual([{ kind: "resize", cols: 110, rows: 33 }]);
    await expect.poll(() => phone.grids).toEqual(["200x120", "100x30", "110x33"]);

    // Another client takes control: its channel attaches before the presize channel closes.
    const take = new AbortController();
    const taken = await streams.acquire(REFERENCE, { cols: 60, rows: 20 }, take.signal);
    presize.abort();
    await presized.closed;
    expect(presized.send({ kind: "data", data: new Uint8Array([1]) })).toBe(false);
    await expect.poll(() => core.log.slice(3)).toEqual(["open 3 active 60x20", "close 2"]);
    await expect.poll(() => desktop.grids.at(-1)).toBe("60x20");
    expect(taken.send({ kind: "data", data: new Uint8Array([7]) })).toBe(true);
    expect(core.opened[2].sent).toEqual([{ kind: "data", data: new Uint8Array([7]) }]);
    core.opened[2].push(text("t"));
    await expect.poll(() => desktop.received).toEqual(["snap1", "p", "t"]);

    // Release with observers left: back to one observe channel, attached before the active one closes.
    take.abort();
    await taken.closed;
    await expect.poll(() => core.log.slice(5)).toEqual(["open 4 observe", "close 3"]);
    expect(streams.channelCount(REFERENCE)).toBe(1);
    expect(phone.received).toEqual(["snap1", "p", "t"]);

    desktop.controller.abort();
    phone.controller.abort();
    await Promise.all([desktop.done, phone.done]);
    expect(core.live()).toEqual([]);
  });

  test("an observer joining a leased terminal snapshots on an observe channel and cuts over to the lease channel", async () => {
    const core = fakeCore();
    const streams = new TerminalStreams(core.opener, { quietMs: QUIET_MS });
    const first = observe(streams);
    const lease = new AbortController();
    const held = await streams.acquire(REFERENCE, { cols: 90, rows: 28 }, lease.signal);
    await expect.poll(() => streams.channelCount(REFERENCE)).toBe(1);

    const late = observe(streams, 2_000);
    await expect.poll(() => late.received).toEqual(["snap3"]);
    expect(core.opened[2]).toMatchObject({ mode: "observe", history: 2_000 });
    // The lease channel stays the one that sizes the PTY; the snapshot channel closes once both are quiet.
    await expect.poll(() => core.live().map(({ id }) => id)).toEqual([2]);
    expect(late.grids.at(-1)).toBe("90x28");
    expect(held.send({ kind: "data", data: new Uint8Array([1]) })).toBe(true);
    core.opened[1].push(text("x"));
    await expect.poll(() => late.received).toEqual(["snap3", "x"]);
    await expect.poll(() => first.received).toEqual(["snap1", "x"]);

    lease.abort();
    first.controller.abort();
    late.controller.abort();
    await Promise.all([first.done, late.done]);
    expect(core.live()).toEqual([]);
  });

  test("the stream ending reaches every observer and settles the lease", async () => {
    const core = fakeCore();
    const streams = new TerminalStreams(core.opener, { quietMs: QUIET_MS });
    const first = observe(streams);
    const second = observe(streams);
    await expect.poll(() => second.received).toEqual(["snap1"]);
    const held = await streams.acquire(REFERENCE, GRID_80, new AbortController().signal);
    await expect.poll(() => streams.channelCount(REFERENCE)).toBe(1);

    core.opened[1].end(new TerminalStreamLost());
    await expect(first.done).rejects.toBeInstanceOf(TerminalStreamLost);
    await expect(second.done).rejects.toBeInstanceOf(TerminalStreamLost);
    await held.closed;
    expect(held.send({ kind: "data", data: new Uint8Array([1]) })).toBe(false);
    expect(streams.channelCount(REFERENCE)).toBe(0);
  });

  test("a terminal that cannot be attached fails observers and leases as unavailable", async () => {
    const core = fakeCore();
    const missing: TerminalChannelOpener = {
      ...core.opener,
      // oxlint-disable-next-line require-yield -- the terminal is gone before any event
      async *observe() {
        throw new TerminalUnavailable();
      },
      active: async () => {
        throw new TerminalUnavailable();
      },
    };
    const streams = new TerminalStreams(missing, { quietMs: QUIET_MS });
    await expect(observe(streams).done).rejects.toBeInstanceOf(TerminalUnavailable);
    await expect(
      streams.acquire(REFERENCE, GRID_80, new AbortController().signal),
    ).rejects.toBeInstanceOf(TerminalUnavailable);
    expect(streams.channelCount(REFERENCE)).toBe(0);
  });

  test("display facts go up the lease's channel as reported, so core merges a colors-only report with the earlier cell", async () => {
    const core = fakeCore();
    const streams = new TerminalStreams(core.opener, { quietMs: QUIET_MS });
    const lease = new AbortController();
    const held = await streams.acquire(REFERENCE, GRID_80, lease.signal);
    const colors = { fg: "#ededef", bg: "#1d1d23", cursor: "#ededef" };
    expect(held.send({ kind: "facts", display: { cell: [18, 36] } })).toBe(true);
    expect(held.send({ kind: "facts", display: colors })).toBe(true);
    expect(core.opened[0]?.sent).toEqual([
      { kind: "facts", display: { cell: [18, 36] } },
      { kind: "facts", display: colors },
    ]);
    lease.abort();
    await held.closed;
    expect(held.send({ kind: "facts", display: colors })).toBe(false);
  });

  test("a lease whose attach fails leaves observers on their channel", async () => {
    const core = fakeCore();
    const flaky: TerminalChannelOpener = {
      ...core.opener,
      active: async () => {
        throw new TerminalUnavailable();
      },
    };
    const streams = new TerminalStreams(flaky, { quietMs: QUIET_MS });
    const watcher = observe(streams);
    await expect.poll(() => watcher.received).toEqual(["snap1"]);
    await expect(
      streams.acquire(REFERENCE, GRID_80, new AbortController().signal),
    ).rejects.toBeInstanceOf(TerminalUnavailable);
    core.opened[0].push(text("still"));
    await expect.poll(() => watcher.received).toEqual(["snap1", "still"]);
    expect(core.live().map(({ id }) => id)).toEqual([1]);
    watcher.controller.abort();
    await watcher.done;
  });

  test("while leased, a PTY size set by another core viewer reaches observers; echoes of the lease's own resizes do not", async () => {
    const core = fakeCore();
    const sizeListeners = new Set<(event: TerminalSizeEvent) => void>();
    const opener: TerminalChannelOpener = {
      ...core.opener,
      watchSizes(listener) {
        sizeListeners.add(listener);
        return () => sizeListeners.delete(listener);
      },
    };
    const coreSize = (cols: number, rows: number) => {
      for (const listener of sizeListeners)
        listener({ coreId: REFERENCE.coreId, address: REFERENCE.terminalId, cols, rows });
    };
    const streams = new TerminalStreams(opener, { quietMs: QUIET_MS });
    const watcher = observe(streams);
    const lease = new AbortController();
    const held = await streams.acquire(REFERENCE, { cols: 100, rows: 30 }, lease.signal);
    await expect.poll(() => streams.channelCount(REFERENCE)).toBe(1);
    expect(held.send({ kind: "resize", cols: 110, rows: 33 })).toBe(true);
    await expect.poll(() => watcher.grids).toEqual(["200x120", "100x30", "110x33"]);

    // Core's size events for the lease's own attach and resize arrive late: they must not walk observers back.
    coreSize(100, 30);
    coreSize(110, 33);
    // herdr-app attaches elsewhere and core sizes the PTY to it.
    coreSize(70, 20);
    await expect.poll(() => watcher.grids).toEqual(["200x120", "100x30", "110x33", "70x20"]);

    lease.abort();
    watcher.controller.abort();
    await watcher.done;
    expect(sizeListeners.size).toBe(0);
  });
});

// A fake PTY that fans the same numbered ticker out to every attached channel, each channel with its own latency, the way
// core and Host daemon deliver one PTY's output over several `terminal.attach` channels. Snapshots describe the ticker
// position at attach, so an observer's stream is byte-exact exactly when it reads `SNAP@n;` followed by every line after n.
const RIS = "\x1bc";

function tickerCore(
  latencyOf: (id: number, mode: "observe" | "active") => number,
  snapshotDelayMs = 0,
) {
  let count = 0;
  let nextId = 0;
  const channels = new Set<{
    latency: number;
    push: (event: TerminalStreamEvent, delay: number) => void;
  }>();
  const open = (mode: "observe" | "active", signal: AbortSignal) => {
    nextId += 1;
    const latency = latencyOf(nextId, mode);
    const queue: TerminalStreamEvent[] = [];
    let wake: (() => void) | undefined;
    const channel = {
      latency,
      push(event: TerminalStreamEvent, delay: number) {
        setTimeout(() => {
          queue.push(event);
          wake?.();
        }, delay);
      },
    };
    if (mode === "observe") channel.push({ kind: "resize", cols: 200, rows: 120 }, latency);
    channel.push(text(`\x18SNAP@${count};`), latency + (mode === "active" ? snapshotDelayMs : 0));
    channels.add(channel);
    signal.addEventListener("abort", () => {
      channels.delete(channel);
      wake?.();
    });
    return (async function* events() {
      while (!signal.aborted) {
        const next = queue.shift();
        if (next) yield next;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    })();
  };
  const opener: TerminalChannelOpener = {
    observe: (_reference, signal) => open("observe", signal),
    active: async (_reference, _grid, signal) => ({
      send: () => true,
      events: open("active", signal),
    }),
  };
  const tick = () => {
    count += 1;
    const line = text(`#${String(count).padStart(6, "0")}\n`);
    for (const channel of channels) channel.push(line, channel.latency);
  };
  return { opener, tick, count: () => count, channels };
}

/** Assert an observer saw one snapshot followed by every ticker line after it, in order, once. */
function expectExactTicker(received: string[], last: number) {
  const all = received.join("");
  const prefix = "\x18SNAP@";
  expect(all.startsWith(prefix)).toBe(true);
  const header = all.slice(prefix.length, all.indexOf(";"));
  const from = Number(header);
  expect(Number.isInteger(from)).toBe(true);
  const rest = all.slice(prefix.length + header.length + 1);
  expect(rest.includes("SNAP")).toBe(false);
  expect(rest.includes(RIS)).toBe(false);
  const expected = Array.from(
    { length: last - from },
    (_, index) => `#${String(from + index + 1).padStart(6, "0")}\n`,
  );
  expect(rest).toBe(expected.join(""));
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("TerminalStreams byte-exact cutover", () => {
  test("a numbered ticker streams through lease changes under continuous output with nothing lost or repeated", async () => {
    // Channel latencies differ so the channel being left is sometimes ahead of and sometimes behind its successor.
    const latencies = [0, 6, 1, 9, 3, 7, 2];
    const core = tickerCore((id) => latencies[id % latencies.length] ?? 0, 12);
    const streams = new TerminalStreams(core.opener);
    const timer = setInterval(() => {
      for (let line = 0; line < 4; line += 1) core.tick();
    }, 1);
    try {
      const desktop = observe(streams, 2_000);
      const phone = observe(streams);
      await sleep(80);
      const late = observe(streams, 10_000);
      await sleep(80);
      const presize = new AbortController();
      await streams.acquire(REFERENCE, { cols: 100, rows: 30 }, presize.signal);
      await sleep(150);
      const take = new AbortController();
      await streams.acquire(REFERENCE, { cols: 60, rows: 20 }, take.signal);
      presize.abort();
      await sleep(150);
      take.abort();
      await sleep(150);
      clearInterval(timer);
      await expect.poll(() => streams.channelCount(REFERENCE), { timeout: 3_000 }).toBe(1);
      await sleep(60);
      for (const watcher of [desktop, phone, late])
        expectExactTicker(watcher.received, core.count());
      expect(streams.resyncs).toBe(0);
      for (const watcher of [desktop, phone, late]) watcher.controller.abort();
    } finally {
      clearInterval(timer);
    }
  });

  test("a lease taken on a long-lived observe channel never leaks the active channel's late snapshot", async () => {
    const core = tickerCore(() => 0, 40);
    const streams = new TerminalStreams(core.opener, { maxHandoffMs: 50 });
    const watcher = observe(streams);
    core.tick();
    await sleep(120);
    const lease = new AbortController();
    await streams.acquire(REFERENCE, GRID_80, lease.signal);
    await expect.poll(() => streams.channelCount(REFERENCE), { timeout: 2_000 }).toBe(1);
    core.tick();
    await sleep(40);
    expectExactTicker(watcher.received, core.count());
    lease.abort();
    watcher.controller.abort();
  });

  test("a lone observer that stops reading keeps flow control and loses nothing", async () => {
    const core = tickerCore(() => 0);
    const streams = new TerminalStreams(core.opener, { observerHighWaterBytes: 1_024 });
    const controller = new AbortController();
    const events = streams.observe(REFERENCE, controller.signal);
    expect((await events.next()).value).toEqual({ kind: "resize", cols: 200, rows: 120 });
    for (let line = 0; line < 400; line += 1) core.tick();
    await sleep(30);
    const received: string[] = [];
    const reading = (async () => {
      for (;;) {
        const { value, done } = await events.next();
        if (done) return;
        if (value.kind === "data") received.push(new TextDecoder().decode(value.data));
      }
    })();
    await expect.poll(() => received.join("").endsWith("#000400\n")).toBe(true);
    expectExactTicker(received, core.count());
    expect(streams.resyncs).toBe(0);
    controller.abort();
    await reading;
  });

  test("a lagging observer is resynced through its own snapshot without stalling the others", async () => {
    const core = tickerCore(() => 0);
    const streams = new TerminalStreams(core.opener, { observerHighWaterBytes: 1_024 });
    const fast = observe(streams);
    const slowController = new AbortController();
    const slow = streams.observe(REFERENCE, slowController.signal);
    const first = await slow.next();
    expect(first.value).toEqual({ kind: "resize", cols: 200, rows: 120 });
    for (let line = 0; line < 400; line += 1) core.tick();
    // The fast observer keeps up although the slow one stopped reading.
    await expect.poll(() => fast.received.join("").endsWith("#000400\n")).toBe(true);
    let slowText = "";
    const reading = (async () => {
      for (;;) {
        const { value, done } = await slow.next();
        if (done) return;
        if (value.kind === "data") slowText += new TextDecoder().decode(value.data);
      }
    })();
    await expect.poll(() => slowText.includes(`${RIS}\x18SNAP@400;`)).toBe(true);
    core.tick();
    await expect.poll(() => slowText.endsWith("#000401\n")).toBe(true);
    expect(streams.resyncs).toBe(1);
    expectExactTicker(fast.received, core.count());
    slowController.abort();
    fast.controller.abort();
    await reading;
  });
});
