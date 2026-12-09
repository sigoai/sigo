import type { CoreObservationRoute, CoreSessions } from "@sigo/environment/server";

import type { TerminalGrid, TerminalReference } from "../contract.ts";
import {
  observeTerminal,
  openActiveTerminal,
  TerminalUnavailable,
} from "../infrastructure/core-directory.ts";

// Single underlying `herdr-core` stream per terminal (ADR-0047 decision 8). Every observer of a terminal reads one
// `terminal.attach` channel: `observe: true` while no lease is held, one `observe: false` channel sized to the lease
// grid while a presize or take lease is held. Screen bytes from that channel fan out to all observers; lease input,
// resizes, automatic answers, and facts go up the same channel.
//
// Cutover is make-before-break: the next channel attaches before the previous one closes, so the PTY never falls back
// to core's unheld 200x120 grid in between. Observers already reading the previous channel keep reading it until both
// channels have been quiet (all frames pulled, credit returned, nothing new for `quietMs`); at that point both have
// delivered the same PTY output, so moving them over loses and repeats nothing. Observers joining an already started
// channel need their own snapshot (and history), so they get a fresh channel that the others then cut over to.

/** Screen output or a PTY grid change seen by an observer. */
export type TerminalStreamEvent =
  | { kind: "resize"; cols: number; rows: number }
  | { kind: "data"; data: Uint8Array };

/** Command written up an active channel (same shape as hc-rpc `ViewerCommand`). */
export type TerminalStreamCommand =
  | { kind: "data"; data: Uint8Array; onWritten?: (epochMs: number) => void }
  | { kind: "automatic"; data: Uint8Array }
  | ({ kind: "resize" } & TerminalGrid)
  | { kind: "facts"; cell: readonly [number, number] };

/** Core's report that a terminal's PTY now has this grid (`size` event), whoever caused it. */
export interface TerminalSizeEvent {
  coreId: string;
  address: string;
  cols: number;
  rows: number;
}

/** Opens underlying core channels; injected so the multiplexer can be tested without a core. */
export interface TerminalChannelOpener {
  /**
   * Core `size` events. Active channels carry no RESIZE frames, so while a lease holds the stream this is how a size set by
   * another core viewer (herdr-app, `hc attach`) reaches observers.
   */
  watchSizes?(listener: (event: TerminalSizeEvent) => void): () => void;
  /** Observe channel; throws `TerminalUnavailable` / `TerminalStreamLost` like `observeTerminal`. */
  observe(
    reference: TerminalReference,
    signal: AbortSignal,
    onRoute: (route: CoreObservationRoute) => void,
    history: number | undefined,
  ): AsyncGenerator<TerminalStreamEvent>;
  /** Active channel sized to `grid` (PTY follows the last attached active channel). */
  active(
    reference: TerminalReference,
    grid: TerminalGrid,
    signal: AbortSignal,
    onRoute: (route: CoreObservationRoute) => void,
    history: number | undefined,
  ): Promise<{
    send: (command: TerminalStreamCommand) => boolean;
    events: AsyncGenerator<TerminalStreamEvent>;
  }>;
}

/** Opener backed by the environment's core sessions. */
export function coreChannelOpener(
  coreSessions: CoreSessions,
  environmentId: string,
): TerminalChannelOpener {
  return {
    observe: (reference, signal, onRoute, history) =>
      observeTerminal(
        coreSessions,
        environmentId,
        reference,
        signal,
        onRoute,
        history === undefined ? {} : { history },
      ),
    active: (reference, grid, signal, onRoute, history) =>
      openActiveTerminal(coreSessions, environmentId, reference, grid, signal, onRoute, history),
    watchSizes: (listener) =>
      coreSessions.projection?.onTerminalSize(listener) ?? (() => undefined),
  };
}

/** A lease's view of the terminal stream: commands reach whichever active channel is current. */
export interface TerminalStreamLease {
  send(command: TerminalStreamCommand): boolean;
  /** Resolves once the lease no longer drives the stream: released, superseded by a newer lease, or the stream ended. */
  readonly closed: Promise<void>;
}

export interface TerminalStreamsOptions {
  /** Quiet window after which two channels are known to have delivered the same output. */
  quietMs?: number;
  /** Upper bound on a cutover during continuous output; observers are then moved over regardless. */
  maxHandoffMs?: number;
}

/** Quiet window: covers core's fan-out to sibling channels and one event-loop turn of credit return. */
const QUIET_MS = 30;
const MAX_HANDOFF_MS = 2_000;
/** Core `size` events for grids a lease sent this recently are echoes of its own resizes. */
const OWN_SIZE_ECHO_MS = 2_000;
/** Pause pulling from a channel (and so returning credit to core) while any observer has this much queued. */
const OBSERVER_HIGH_WATER_BYTES = 256 * 1024;

interface Lease {
  grid: TerminalGrid;
  /** Grids this lease put on the PTY recently (attach and resizes), to tell core's echoes from foreign sizes. */
  readonly sent: { grid: TerminalGrid; at: number }[];
  cell?: readonly [number, number];
  released: boolean;
  settle: () => void;
}

interface Channel {
  readonly mode: "observe" | "active";
  readonly owner: Lease | undefined;
  readonly history: number | undefined;
  readonly controller: AbortController;
  readonly subscribers: Set<Subscriber>;
  readonly openedAt: number;
  send?: (command: TerminalStreamCommand) => boolean;
  grid?: TerminalGrid;
  route?: CoreObservationRoute;
  attached: boolean;
  started: boolean;
  blocked: boolean;
  lastEventAt: number;
  drained?: () => void;
  readonly waiters: { resolve: () => void; reject: (error: unknown) => void }[];
}

interface Subscriber {
  readonly history: number | undefined;
  readonly onRoute: ((route: CoreObservationRoute) => void) | undefined;
  readonly queue: TerminalStreamEvent[];
  queuedBytes: number;
  channel?: Channel;
  grid?: TerminalGrid;
  route?: CoreObservationRoute;
  received: boolean;
  ended: boolean;
  error?: unknown;
  wake?: () => void;
}

interface Stream {
  readonly key: string;
  readonly reference: TerminalReference;
  readonly subscribers: Set<Subscriber>;
  /** Oldest first; the last one is the target every other channel cuts over to. */
  readonly channels: Channel[];
  lease?: Lease;
  timer?: ReturnType<typeof setTimeout>;
}

function streamKey({ coreId, address }: TerminalReference) {
  return JSON.stringify([coreId, address]);
}

function sameGrid(a: TerminalGrid | undefined, b: TerminalGrid | undefined) {
  return a?.cols === b?.cols && a?.rows === b?.rows;
}

function sameRoute(a: CoreObservationRoute | undefined, b: CoreObservationRoute) {
  return a?.pid === b.pid && a.createdMs === b.createdMs;
}

export class TerminalStreams {
  readonly #opener: TerminalChannelOpener;
  readonly #quietMs: number;
  readonly #maxHandoffMs: number;
  readonly #streams = new Map<string, Stream>();
  #unwatchSizes: (() => void) | undefined;

  constructor(opener: TerminalChannelOpener, options: TerminalStreamsOptions = {}) {
    this.#opener = opener;
    this.#quietMs = options.quietMs ?? QUIET_MS;
    this.#maxHandoffMs = options.maxHandoffMs ?? MAX_HANDOFF_MS;
  }

  /** Underlying core channels currently open for this terminal (diagnostics and tests). */
  channelCount(reference: TerminalReference): number {
    return this.#streams.get(streamKey(reference))?.channels.length ?? 0;
  }

  /**
   * Observe a terminal: the first events are the snapshot (and `history` lines) of the channel this observer starts on,
   * followed by every byte of PTY output. Ends when the terminal finishes; throws `TerminalUnavailable` when it cannot be
   * attached and `TerminalStreamLost` when the core stream drops while the terminal is still live.
   */
  observe(
    reference: TerminalReference,
    signal: AbortSignal,
    onRoute?: (route: CoreObservationRoute) => void,
    options: { history?: number } = {},
  ): AsyncGenerator<TerminalStreamEvent> {
    const subscriber: Subscriber = {
      history: options.history,
      onRoute,
      queue: [],
      queuedBytes: 0,
      received: false,
      ended: false,
    };
    if (signal.aborted) subscriber.ended = true;
    else {
      const stream = this.#stream(reference);
      stream.subscribers.add(subscriber);
      signal.addEventListener("abort", () => this.#unsubscribe(stream, subscriber), {
        once: true,
      });
      this.#join(stream, subscriber);
    }
    return this.#read(subscriber);
  }

  /**
   * Acquire a lease (presize or take): attaches an active channel sized to `grid` before any previous channel closes,
   * then serves every observer from it. Aborting `signal` releases the lease; with observers left the stream returns to
   * a single observe channel (attached before the active one closes). Throws like the opener when the attach fails.
   */
  async acquire(
    reference: TerminalReference,
    grid: TerminalGrid,
    signal: AbortSignal,
  ): Promise<TerminalStreamLease> {
    const stream = this.#stream(reference);
    let settle!: () => void;
    const closed = new Promise<void>((resolve) => (settle = resolve));
    const lease: Lease = {
      grid,
      sent: [{ grid, at: performance.now() }],
      released: false,
      settle,
    };
    const previous = stream.lease;
    stream.lease = lease;
    previous?.settle();
    const release = () => {
      if (lease.released) return;
      lease.released = true;
      lease.settle();
      if (stream.lease !== lease) return;
      delete stream.lease;
      this.#reconcile(stream);
    };
    signal.addEventListener("abort", release, { once: true });
    const channel = this.#open(stream, { mode: "active", owner: lease, history: undefined });
    try {
      await this.#attached(channel);
    } catch (error) {
      release();
      throw error;
    }
    return {
      send: (command) => this.#send(stream, lease, command),
      closed,
    };
  }

  #stream(reference: TerminalReference): Stream {
    const key = streamKey(reference);
    let stream = this.#streams.get(key);
    if (!stream) {
      stream = { key, reference, subscribers: new Set(), channels: [] };
      this.#streams.set(key, stream);
      this.#unwatchSizes ??= this.#opener.watchSizes?.((event) => this.#coreSized(event));
    }
    return stream;
  }

  /** Put a new observer on the target channel when it has not delivered anything yet, otherwise on a fresh channel. */
  #join(stream: Stream, subscriber: Subscriber) {
    const target = stream.channels.at(-1);
    if (
      target &&
      !target.started &&
      (subscriber.history ?? 0) <= (target.history ?? 0) &&
      (target.mode === "observe" ? !stream.lease : target.owner === stream.lease)
    ) {
      this.#assign(subscriber, target);
      return;
    }
    if (!target) {
      this.#reconcile(stream, subscriber.history);
      const opened = stream.channels.at(-1);
      if (opened) this.#assign(subscriber, opened);
      return;
    }
    // The snapshot comes from an observe channel of its own (it never sizes the PTY), which then cuts over to the target.
    const channel = this.#open(
      stream,
      { mode: "observe", owner: undefined, history: subscriber.history },
      true,
    );
    this.#assign(subscriber, channel);
  }

  #assign(subscriber: Subscriber, channel: Channel) {
    subscriber.channel?.subscribers.delete(subscriber);
    subscriber.channel = channel;
    channel.subscribers.add(subscriber);
    if (channel.route) this.#route(subscriber, channel.route);
    if (channel.grid && channel.started && !sameGrid(subscriber.grid, channel.grid))
      this.#deliver(subscriber, { kind: "resize", ...channel.grid });
  }

  #unsubscribe(stream: Stream, subscriber: Subscriber) {
    if (!stream.subscribers.delete(subscriber)) return;
    subscriber.channel?.subscribers.delete(subscriber);
    this.#end(subscriber);
    subscriber.channel?.drained?.();
    this.#reconcile(stream);
  }

  /** Bring the channel set in line with the stream's lease and observers. */
  #reconcile(stream: Stream, history?: number) {
    if (!stream.lease && !stream.subscribers.size) {
      this.#closeStream(stream);
      return;
    }
    const target = stream.channels.at(-1);
    const lease = stream.lease;
    const matches = lease
      ? target?.mode === "active" && target.owner === lease
      : target?.mode === "observe";
    if (!matches)
      this.#open(
        stream,
        lease
          ? { mode: "active", owner: lease, history }
          : { mode: "observe", owner: undefined, history },
      );
    this.#scheduleCutover(stream);
  }

  #open(
    stream: Stream,
    spec: Pick<Channel, "mode" | "owner" | "history">,
    beforeTarget = false,
  ): Channel {
    const channel: Channel = {
      ...spec,
      controller: new AbortController(),
      subscribers: new Set(),
      openedAt: performance.now(),
      attached: false,
      started: false,
      blocked: false,
      lastEventAt: performance.now(),
      waiters: [],
    };
    if (beforeTarget && stream.channels.length)
      stream.channels.splice(stream.channels.length - 1, 0, channel);
    else stream.channels.push(channel);
    void this.#pump(stream, channel);
    return channel;
  }

  /** Resolves once the channel attached; rejects with the attach failure. */
  #attached(channel: Channel): Promise<void> {
    if (channel.attached) return Promise.resolve();
    return new Promise((resolve, reject) => channel.waiters.push({ resolve, reject }));
  }

  async #pump(stream: Stream, channel: Channel) {
    const { signal } = channel.controller;
    const onRoute = (route: CoreObservationRoute) => {
      channel.route = route;
      for (const subscriber of channel.subscribers) this.#route(subscriber, route);
    };
    let failure: unknown;
    try {
      let events: AsyncGenerator<TerminalStreamEvent>;
      if (channel.mode === "active") {
        const owner = channel.owner;
        if (!owner) throw new Error("Active channel without a lease.");
        const opened = await this.#opener.active(
          stream.reference,
          owner.grid,
          signal,
          onRoute,
          channel.history,
        );
        channel.send = opened.send;
        channel.grid = owner.grid;
        events = opened.events;
        this.#markAttached(stream, channel);
      } else {
        events = this.#opener.observe(stream.reference, signal, onRoute, channel.history);
      }
      for await (const event of events) {
        if (signal.aborted) break;
        if (!channel.attached) this.#markAttached(stream, channel);
        channel.started = true;
        channel.lastEventAt = performance.now();
        if (event.kind === "resize") channel.grid = { cols: event.cols, rows: event.rows };
        for (const subscriber of channel.subscribers) this.#deliver(subscriber, event);
        this.#scheduleCutover(stream);
        await this.#gate(channel);
      }
      if (!channel.started && !signal.aborted) failure = new TerminalUnavailable();
    } catch (error) {
      failure = error;
    }
    this.#channelEnded(stream, channel, failure);
  }

  #markAttached(stream: Stream, channel: Channel) {
    channel.attached = true;
    if (channel.mode === "active") {
      channel.started = true;
      channel.lastEventAt = performance.now();
      const owner = channel.owner;
      if (owner && !sameGrid(owner.grid, channel.grid)) {
        if (channel.send?.({ kind: "resize", ...owner.grid })) channel.grid = owner.grid;
      }
      if (owner?.cell) channel.send?.({ kind: "facts", cell: owner.cell });
      // Core sized the PTY to this channel: observers on other active channels see no RESIZE frame for it.
      if (channel.grid) this.#activeResized(stream, channel.grid);
    }
    for (const { resolve } of channel.waiters.splice(0)) resolve();
    this.#scheduleCutover(stream);
  }

  /** Wait while any observer of this channel is backed up; pulling the next frame returns credit to core. */
  async #gate(channel: Channel) {
    while (
      !channel.controller.signal.aborted &&
      [...channel.subscribers].some(
        (subscriber) => subscriber.queuedBytes > OBSERVER_HIGH_WATER_BYTES,
      )
    ) {
      channel.blocked = true;
      await new Promise<void>((resolve) => (channel.drained = resolve));
      delete channel.drained;
    }
    channel.blocked = false;
  }

  #channelEnded(stream: Stream, channel: Channel, failure: unknown) {
    const closedByUs = channel.controller.signal.aborted;
    const index = stream.channels.indexOf(channel);
    if (index >= 0) stream.channels.splice(index, 1);
    channel.controller.abort();
    for (const { reject } of channel.waiters.splice(0))
      reject(failure ?? new TerminalUnavailable());
    if (closedByUs || index < 0) return;
    const target = stream.channels.at(-1);
    if (target && !channel.attached) {
      // Only this attach failed (a lease, or a late observer's snapshot): observers on other channels carry on.
      for (const subscriber of channel.subscribers) {
        stream.subscribers.delete(subscriber);
        this.#end(subscriber, failure ?? new TerminalUnavailable());
      }
      const owner = channel.owner;
      if (
        owner &&
        stream.lease === owner &&
        !stream.channels.some((other) => other.owner === owner && other.attached)
      ) {
        // The lease never got a channel: it is over (`acquire` rejects with the failure).
        delete stream.lease;
        owner.settle();
      }
      this.#reconcile(stream);
      return;
    }
    if (target && index < stream.channels.length) {
      // A channel being cut over ended on its own: its observers move to the target now.
      for (const subscriber of channel.subscribers) this.#assign(subscriber, target);
      return;
    }
    // The target ended: the terminal finished or its stream is gone for every observer.
    for (const subscriber of stream.subscribers) {
      const error = failure ?? (subscriber.received ? undefined : new TerminalUnavailable());
      this.#end(subscriber, error);
    }
    stream.subscribers.clear();
    stream.lease?.settle();
    delete stream.lease;
    this.#closeStream(stream);
  }

  #closeStream(stream: Stream) {
    if (stream.timer) clearTimeout(stream.timer);
    delete stream.timer;
    for (const channel of stream.channels) channel.controller.abort();
    stream.channels.length = 0;
    if (this.#streams.get(stream.key) === stream) this.#streams.delete(stream.key);
    if (!this.#streams.size) {
      this.#unwatchSizes?.();
      this.#unwatchSizes = undefined;
    }
  }

  /** Move observers from older channels to the target once both have gone quiet, then close the older ones. */
  #scheduleCutover(stream: Stream) {
    if (stream.timer) clearTimeout(stream.timer);
    delete stream.timer;
    const target = stream.channels.at(-1);
    if (!target?.attached || stream.channels.length < 2) return;
    const now = performance.now();
    let wait = Infinity;
    for (const channel of stream.channels.slice(0, -1)) {
      if (!channel.subscribers.size) {
        this.#retire(stream, channel);
        continue;
      }
      const quietAt = Math.max(channel.lastEventAt, target.lastEventAt) + this.#quietMs;
      const forcedAt = channel.openedAt + this.#maxHandoffMs;
      const ready = target.started && channel.started;
      const quiet = ready && !target.blocked && !channel.blocked && now >= quietAt;
      if (quiet || (ready && now >= forcedAt)) {
        for (const subscriber of channel.subscribers) this.#assign(subscriber, target);
        this.#retire(stream, channel);
        continue;
      }
      wait = Math.min(wait, Math.max(0, Math.min(quietAt, forcedAt) - now));
    }
    if (wait !== Infinity) {
      stream.timer = setTimeout(() => this.#scheduleCutover(stream), Math.ceil(wait) + 1);
    }
  }

  #retire(stream: Stream, channel: Channel) {
    const index = stream.channels.indexOf(channel);
    if (index >= 0) stream.channels.splice(index, 1);
    channel.controller.abort();
    channel.drained?.();
  }

  #send(stream: Stream, lease: Lease, command: TerminalStreamCommand): boolean {
    if (lease.released || stream.lease !== lease) return false;
    let channel: Channel | undefined;
    for (let index = stream.channels.length - 1; index >= 0; index -= 1) {
      const candidate = stream.channels[index];
      if (candidate?.owner === lease && candidate.attached && candidate.send) {
        channel = candidate;
        break;
      }
    }
    if (!channel?.send) return false;
    if (command.kind === "facts") lease.cell = command.cell;
    if (!channel.send(command)) return false;
    if (command.kind === "resize") {
      lease.grid = { cols: command.cols, rows: command.rows };
      const at = performance.now();
      lease.sent.push({ grid: lease.grid, at });
      while (lease.sent.length > 8 || (lease.sent[0] && at - lease.sent[0].at > OWN_SIZE_ECHO_MS))
        lease.sent.shift();
      this.#activeResized(stream, lease.grid);
    }
    return true;
  }

  /** Core sized a terminal's PTY: forward sizes set by another viewer while an active channel serves the stream. */
  #coreSized({ coreId, address, cols, rows }: TerminalSizeEvent) {
    const stream = this.#streams.get(JSON.stringify([coreId, address]));
    const target = stream?.channels.at(-1);
    if (!stream || target?.mode !== "active" || !target.attached) return;
    const grid = { cols, rows };
    const now = performance.now();
    const echo = stream.lease?.sent.some(
      (sent) => sameGrid(sent.grid, grid) && now - sent.at <= OWN_SIZE_ECHO_MS,
    );
    if (!echo) this.#activeResized(stream, grid);
  }

  /** The PTY now has `grid`: tell observers of active channels, which receive no RESIZE frames from core. */
  #activeResized(stream: Stream, grid: TerminalGrid) {
    for (const channel of stream.channels) {
      if (channel.mode !== "active" || !channel.attached) continue;
      channel.grid = grid;
      for (const subscriber of channel.subscribers)
        if (!sameGrid(subscriber.grid, grid))
          this.#deliver(subscriber, { kind: "resize", ...grid });
    }
  }

  #route(subscriber: Subscriber, route: CoreObservationRoute) {
    if (sameRoute(subscriber.route, route)) return;
    subscriber.route = route;
    subscriber.onRoute?.(route);
  }

  #deliver(subscriber: Subscriber, event: TerminalStreamEvent) {
    if (subscriber.ended) return;
    if (event.kind === "resize") subscriber.grid = { cols: event.cols, rows: event.rows };
    else subscriber.queuedBytes += event.data.byteLength;
    subscriber.received = true;
    subscriber.queue.push(event);
    subscriber.wake?.();
  }

  #end(subscriber: Subscriber, error?: unknown) {
    if (subscriber.ended) return;
    subscriber.ended = true;
    if (error !== undefined) subscriber.error = error;
    subscriber.wake?.();
  }

  async *#read(subscriber: Subscriber): AsyncGenerator<TerminalStreamEvent> {
    for (;;) {
      const next = subscriber.queue.shift();
      if (next) {
        if (next.kind === "data") {
          subscriber.queuedBytes -= next.data.byteLength;
          subscriber.channel?.drained?.();
        }
        yield next;
        continue;
      }
      if (subscriber.ended) {
        if (subscriber.error !== undefined) throw subscriber.error;
        return;
      }
      await new Promise<void>((resolve) => (subscriber.wake = resolve));
      delete subscriber.wake;
    }
  }
}
