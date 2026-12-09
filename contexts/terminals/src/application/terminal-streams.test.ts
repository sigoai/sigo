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

// ADR-0047 decision 8: one underlying `terminal.attach` channel per terminal, fanned out to every observer.
// The fake opener behaves like herdr-core as probed on an isolated core: every attach starts with a full-screen
// snapshot, observe channels push RESIZE first, active channels carry raw output but never RESIZE notifications.

const REFERENCE: TerminalReference = { environmentId: "env-1", coreId: "core-1", address: "t1" };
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
        listener({ coreId: REFERENCE.coreId, address: REFERENCE.address, cols, rows });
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
