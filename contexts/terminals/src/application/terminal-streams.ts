import type { CoreObservationRoute } from "@sigo/environment/server";

import type { TerminalGrid, TerminalReference } from "../contract.ts";
import { TerminalUnavailable } from "../infrastructure/core-directory.ts";
import { activeResized, coreSized, sendCommand } from "./terminal-streams-channel-ops.ts";
import { cutover, retire, syncLogs, type CutoverHost } from "./terminal-streams-cutover.ts";
import {
  backedUp,
  deliver,
  deliverData,
  endSubscriber,
  readSubscriber,
  resume,
  route as routeEvent,
  type DeliveryHost,
} from "./terminal-streams-delivery.ts";
import {
  MAX_HANDOFF_MS,
  OBSERVER_HIGH_WATER_BYTES,
  QUIET_MS,
  RESET,
  sameGrid,
  sameRoute,
  streamKey,
  type Channel,
  type Lease,
  type Stream,
  type Subscriber,
  type TerminalChannelOpener,
  type TerminalStreamLease,
  type TerminalStreamsOptions,
  type TerminalStreamEvent,
} from "./terminal-streams-types.ts";
export * from "./terminal-streams-types.ts";

// Single underlying `herdr-core` stream per terminal (ADR-0049 decision 8). Every observer of a terminal reads one
// `terminal.attach` channel: `observe: true` while no lease is held, one `observe: false` channel sized to the lease
// grid while a presize or take lease is held. Screen bytes from that channel fan out to all observers; lease input,
// resizes, automatic answers, and facts go up the same channel.
//
// Cutover is make-before-break: the next channel attaches before the previous one closes, so the PTY never falls back
// to core's unheld 200x120 grid in between. Observers already reading the previous channel keep reading it until the
// two channels are spliced byte-exactly: a channel's attach snapshot is never delivered to observers that already have
// a screen, and the splice point is either the end of both channels once both went quiet (`quietMs` with nothing new,
// so core fanned the same output to both) or, under continuous output, a content alignment of their recent bytes (see
// `stream-splice.ts`). When no alignment is found within `maxHandoffMs`, observers are resynced explicitly: a terminal
// reset followed by the new channel's snapshot and everything after it. Observers joining an already started channel
// need their own snapshot (and history), so they get a fresh channel that is then spliced onto the shared one.
//
// Backpressure follows the fastest observer: the stream's channels stop pulling (and so stop returning credit to core)
// only while every observer is backed up, so a lone viewer keeps lossless flow control while a slow observer never holds
// credit for the others. An observer that is backed up while another keeps up stops receiving, and once it has drained
// it is resynced through its own snapshot channel like a late joiner.

export class TerminalStreams {
  readonly #opener: TerminalChannelOpener;
  readonly #quietMs: number;
  readonly #maxHandoffMs: number;
  readonly #highWaterBytes: number;
  #resyncs = 0;
  readonly #streams = new Map<string, Stream>();
  #unwatchSizes: (() => void) | undefined;

  constructor(opener: TerminalChannelOpener, options: TerminalStreamsOptions = {}) {
    this.#opener = opener;
    this.#quietMs = options.quietMs ?? QUIET_MS;
    this.#maxHandoffMs = options.maxHandoffMs ?? MAX_HANDOFF_MS;
    this.#highWaterBytes = options.observerHighWaterBytes ?? OBSERVER_HIGH_WATER_BYTES;
  }

  /** Observers resynced (reset plus snapshot) because they lagged or a cutover could not be aligned. */
  get resyncs(): number {
    return this.#resyncs;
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
    options: { history?: number; initialGrid?: TerminalGrid } = {},
  ): AsyncGenerator<TerminalStreamEvent> {
    const stream = signal.aborted ? undefined : this.#stream(reference);
    const subscriber: Subscriber = {
      stream,
      history: options.history,
      onRoute,
      queue: [],
      queuedBytes: 0,
      received: false,
      lagging: false,
      ended: !stream,
    };
    if (stream) {
      stream.subscribers.add(subscriber);
      signal.addEventListener("abort", () => this.#unsubscribe(stream, subscriber), {
        once: true,
      });
      this.#join(stream, subscriber, options.initialGrid);
    }
    return readSubscriber(this.#deliveryHost, subscriber);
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
    expected?: CoreObservationRoute,
  ): Promise<TerminalStreamLease> {
    const stream = this.#stream(reference);
    let settle!: () => void;
    const closed = new Promise<void>((resolve) => (settle = resolve));
    const lease: Lease = {
      grid,
      ...(expected && { expected }),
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
      if (expected && !sameRoute(channel.route, expected)) throw new TerminalUnavailable();
    } catch (error) {
      release();
      throw error;
    }
    return {
      send: (command) => sendCommand(stream, lease, command),
      closed,
    };
  }

  get #cutoverHost(): CutoverHost {
    return {
      resync: (stream, subscriber) => this.#resync(stream, subscriber),
      assign: (subscriber, channel) => this.#assign(subscriber, channel),
      join: (stream, subscriber) => this.#join(stream, subscriber),
      reconcile: (stream) => this.#reconcile(stream),
      scheduleCutover: (stream) => this.#scheduleCutover(stream),
    };
  }

  get #deliveryHost(): DeliveryHost {
    return {
      highWaterBytes: this.#highWaterBytes,
      resync: (stream, subscriber) => this.#resync(stream, subscriber),
    };
  }

  #stream(reference: TerminalReference): Stream {
    const key = streamKey(reference);
    let stream = this.#streams.get(key);
    if (!stream) {
      stream = { key, reference, subscribers: new Set(), channels: [], paused: [] };
      this.#streams.set(key, stream);
      this.#unwatchSizes ??= this.#opener.watchSizes?.((event) => coreSized(this.#streams, event));
    }
    return stream;
  }

  /** Put a new observer on the target channel when it has not delivered anything yet, otherwise on a fresh channel. */
  #join(stream: Stream, subscriber: Subscriber, initialGrid?: TerminalGrid) {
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
      this.#reconcile(stream, subscriber.history, initialGrid);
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
    if (channel.route) routeEvent(subscriber, channel.route);
    if (channel.grid && channel.started && !sameGrid(subscriber.grid, channel.grid))
      deliver(subscriber, { kind: "resize", ...channel.grid });
  }

  #unsubscribe(stream: Stream, subscriber: Subscriber) {
    if (!stream.subscribers.delete(subscriber)) return;
    subscriber.channel?.subscribers.delete(subscriber);
    endSubscriber(subscriber);
    resume(this.#deliveryHost, stream);
    this.#reconcile(stream);
  }

  /** Bring the channel set in line with the stream's lease and observers. */
  #reconcile(stream: Stream, history?: number, initialGrid?: TerminalGrid) {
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
          : { mode: "observe", owner: undefined, history, ...(initialGrid && { initialGrid }) },
      );
    this.#scheduleCutover(stream);
  }

  #open(
    stream: Stream,
    spec: Pick<Channel, "mode" | "owner" | "history" | "initialGrid">,
    beforeTarget = false,
  ): Channel {
    const channel: Channel = {
      ...spec,
      controller: new AbortController(),
      subscribers: new Set(),
      openedAt: performance.now(),
      attached: false,
      started: false,
      startedAt: 0,
      lastEventAt: performance.now(),
      received: 0,
      waiters: [],
    };
    if (beforeTarget && stream.channels.length)
      stream.channels.splice(stream.channels.length - 1, 0, channel);
    else stream.channels.push(channel);
    syncLogs(stream);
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
      for (const subscriber of channel.subscribers) routeEvent(subscriber, route);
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
        events = channel.initialGrid
          ? this.#opener.observe(
              stream.reference,
              signal,
              onRoute,
              channel.history,
              channel.initialGrid,
            )
          : this.#opener.observe(stream.reference, signal, onRoute, channel.history);
      }
      for await (const event of events) {
        if (signal.aborted) break;
        if (!channel.attached) this.#markAttached(stream, channel);
        const now = performance.now();
        if (!channel.started) {
          channel.started = true;
          channel.startedAt = now;
        }
        channel.lastEventAt = now;
        if (event.kind === "resize") {
          channel.grid = { cols: event.cols, rows: event.rows };
          for (const subscriber of channel.subscribers) deliver(subscriber, event);
        } else {
          channel.received += event.data.byteLength;
          channel.log?.append(event.data);
          for (const subscriber of Array.from(channel.subscribers))
            deliverData(this.#deliveryHost, stream, subscriber, event.data);
        }
        this.#scheduleCutover(stream);
        await this.#gate(stream, signal);
      }
      if (channel.mode === "observe" && !channel.started && !signal.aborted)
        failure = new TerminalUnavailable();
    } catch (error) {
      failure = error;
    }
    this.#channelEnded(stream, channel, failure);
  }

  #markAttached(stream: Stream, channel: Channel) {
    channel.attached = true;
    if (channel.mode === "active") {
      const owner = channel.owner;
      if (owner && !sameGrid(owner.grid, channel.grid)) {
        if (channel.send?.({ kind: "resize", ...owner.grid })) channel.grid = owner.grid;
      }
      if (owner?.display) channel.send?.({ kind: "facts", display: owner.display });
      // Core sized the PTY to this channel: observers on other active channels see no RESIZE frame for it.
      if (channel.grid) activeResized(stream, channel.grid);
    }
    for (const { resolve } of channel.waiters.splice(0)) resolve();
    this.#scheduleCutover(stream);
  }

  /** Wait while every observer of the stream is backed up; pulling the next frame returns credit to core. */
  async #gate(stream: Stream, signal: AbortSignal) {
    while (!signal.aborted && backedUp(this.#deliveryHost, stream))
      await new Promise<void>((resolve) => stream.paused.push(resolve));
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
        endSubscriber(subscriber, failure ?? new TerminalUnavailable());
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
      // A channel being cut over ended on its own: its observers cannot be aligned any more, so they resync.
      for (const subscriber of Array.from(channel.subscribers)) this.#resync(stream, subscriber);
      syncLogs(stream);
      return;
    }
    // The target ended: the terminal finished or its stream is gone for every observer.
    for (const subscriber of stream.subscribers) {
      const error = failure ?? (subscriber.received ? undefined : new TerminalUnavailable());
      endSubscriber(subscriber, error);
    }
    stream.subscribers.clear();
    stream.lease?.settle();
    delete stream.lease;
    this.#closeStream(stream);
  }

  #closeStream(stream: Stream) {
    for (const resolve of stream.paused.splice(0)) resolve();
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

  /** Check pending cutovers periodically while the stream has more than one channel. */
  #scheduleCutover(stream: Stream) {
    // Channels nobody reads any more close as soon as the target is attached (make-before-break).
    if (stream.channels.at(-1)?.attached)
      for (const channel of stream.channels.slice(0, -1))
        if (!channel.subscribers.size) retire(stream, channel);
    if (stream.timer || stream.channels.length < 2) return;
    stream.timer = setTimeout(() => {
      delete stream.timer;
      cutover(this.#cutoverHost, stream, performance.now(), this.#quietMs, this.#maxHandoffMs);
    }, this.#quietMs + 1);
  }

  /** Reset an observer's screen and give it a fresh snapshot: the target's own, or a channel of its own. */
  #resync(stream: Stream, subscriber: Subscriber) {
    if (subscriber.ended) return;
    this.#resyncs += 1;
    delete subscriber.skip;
    deliver(subscriber, RESET);
    const target = stream.channels.at(-1);
    if (target?.started && target.log?.start === 0 && target !== subscriber.channel) {
      this.#assign(subscriber, target);
      deliver(subscriber, { kind: "data", data: target.log.bytes() });
      return;
    }
    subscriber.channel?.subscribers.delete(subscriber);
    delete subscriber.channel;
    this.#join(stream, subscriber);
  }
}
