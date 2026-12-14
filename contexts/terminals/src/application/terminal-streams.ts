import type {
  CoreObservationRoute,
  CoreSession,
  CoreSessions,
  TerminalSizeChange,
} from "@sigo/environment/server";

import type { TerminalGrid, TerminalReference } from "../contract.ts";
import {
  observeTerminal,
  openActiveTerminal,
  TerminalUnavailable,
} from "../infrastructure/core-directory.ts";
import { align, ByteLog, sameBytes, type Alignment } from "./stream-splice.ts";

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

/** Screen output or a PTY grid change seen by an observer. */
export type TerminalStreamEvent =
  | { kind: "resize"; cols: number; rows: number }
  | { kind: "data"; data: Uint8Array };

/** Command written up an active channel (hc-rpc `ViewerCommand`, as the core session's active channel takes it). */
export type TerminalStreamCommand = Parameters<
  Awaited<ReturnType<CoreSession["openActive"]>>["send"]
>[0];

/** Core's report that a terminal's PTY now has this grid (`size` event), whoever caused it. */
export type TerminalSizeEvent = TerminalSizeChange;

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
    initialGrid?: TerminalGrid,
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
    observe: (reference, signal, onRoute, history, initialGrid) =>
      observeTerminal(coreSessions, environmentId, reference, signal, onRoute, {
        ...(history !== undefined && { history }),
        ...(initialGrid && { initialGrid }),
      }),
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
  /** Upper bound on a cutover that cannot be aligned; observers are then resynced (reset plus snapshot). */
  maxHandoffMs?: number;
  /** Bytes an observer may have queued before it stops receiving and is later resynced. */
  observerHighWaterBytes?: number;
}

/** Quiet window: covers core's fan-out to sibling channels and one event-loop turn of credit return. */
const QUIET_MS = 30;
const MAX_HANDOFF_MS = 2_000;
/** Core `size` events for grids a lease sent this recently are echoes of its own resizes. */
const OWN_SIZE_ECHO_MS = 2_000;
/** An observer with this much queued stops receiving and is resynced once drained. */
const OBSERVER_HIGH_WATER_BYTES = 256 * 1024;
/** Recent bytes kept per channel while a cutover is pending, to align channels by content. */
const SPLICE_LOG_BYTES = 256 * 1024;
/** Full terminal reset (RIS) sent ahead of a resync snapshot. */
const RESET: TerminalStreamEvent = { kind: "data", data: new Uint8Array([0x1b, 0x63]) };

interface Lease {
  grid: TerminalGrid;
  /** Grids this lease put on the PTY recently (attach and resizes), to tell core's echoes from foreign sizes. */
  readonly expected?: CoreObservationRoute;
  readonly sent: { grid: TerminalGrid; at: number }[];
  cell?: readonly [number, number];
  released: boolean;
  settle: () => void;
}

interface Channel {
  readonly initialGrid?: TerminalGrid;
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
  /** Set on the first event (the attach snapshot), never on attach alone. */
  started: boolean;
  startedAt: number;
  lastEventAt: number;
  /** Data bytes received so far; positions in `log` count from the channel's first byte. */
  received: number;
  /** Recent bytes, kept only while the stream has more than one channel. */
  log?: ByteLog;
  readonly waiters: { resolve: () => void; reject: (error: unknown) => void }[];
}

interface Subscriber {
  readonly stream: Stream | undefined;
  readonly history: number | undefined;
  readonly onRoute: ((route: CoreObservationRoute) => void) | undefined;
  readonly queue: TerminalStreamEvent[];
  queuedBytes: number;
  channel?: Channel;
  grid?: TerminalGrid;
  route?: CoreObservationRoute;
  received: boolean;
  /** Queued past the high-water mark: receives nothing until drained, then resyncs. */
  lagging: boolean;
  /** Bytes this observer already has that its channel has yet to deliver (it was spliced on ahead). */
  skip?: Uint8Array;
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
  /** Pumps waiting for an observer to drain below the high-water mark. */
  readonly paused: (() => void)[];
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
      send: (command) => this.#send(stream, lease, command),
      closed,
    };
  }

  #stream(reference: TerminalReference): Stream {
    const key = streamKey(reference);
    let stream = this.#streams.get(key);
    if (!stream) {
      stream = { key, reference, subscribers: new Set(), channels: [], paused: [] };
      this.#streams.set(key, stream);
      this.#unwatchSizes ??= this.#opener.watchSizes?.((event) => this.#coreSized(event));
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
    if (channel.route) this.#route(subscriber, channel.route);
    if (channel.grid && channel.started && !sameGrid(subscriber.grid, channel.grid))
      this.#deliver(subscriber, { kind: "resize", ...channel.grid });
  }

  #unsubscribe(stream: Stream, subscriber: Subscriber) {
    if (!stream.subscribers.delete(subscriber)) return;
    subscriber.channel?.subscribers.delete(subscriber);
    this.#end(subscriber);
    this.#resume(stream);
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
    this.#syncLogs(stream);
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
          for (const subscriber of channel.subscribers) this.#deliver(subscriber, event);
        } else {
          channel.received += event.data.byteLength;
          channel.log?.append(event.data);
          for (const subscriber of Array.from(channel.subscribers))
            this.#deliverData(stream, subscriber, event.data);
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
      if (owner?.cell) channel.send?.({ kind: "facts", cell: owner.cell });
      // Core sized the PTY to this channel: observers on other active channels see no RESIZE frame for it.
      if (channel.grid) this.#activeResized(stream, channel.grid);
    }
    for (const { resolve } of channel.waiters.splice(0)) resolve();
    this.#scheduleCutover(stream);
  }

  /** Wait while every observer of the stream is backed up; pulling the next frame returns credit to core. */
  async #gate(stream: Stream, signal: AbortSignal) {
    while (!signal.aborted && this.#backedUp(stream))
      await new Promise<void>((resolve) => stream.paused.push(resolve));
  }

  #backedUp(stream: Stream) {
    let receiving = false;
    for (const subscriber of stream.subscribers) {
      if (subscriber.lagging || subscriber.ended) continue;
      if (subscriber.queuedBytes <= this.#highWaterBytes) return false;
      receiving = true;
    }
    return receiving;
  }

  #resume(stream: Stream) {
    if (!stream.paused.length || this.#backedUp(stream)) return;
    for (const resolve of stream.paused.splice(0)) resolve();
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
      // A channel being cut over ended on its own: its observers cannot be aligned any more, so they resync.
      for (const subscriber of Array.from(channel.subscribers)) this.#resync(stream, subscriber);
      this.#syncLogs(stream);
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
        if (!channel.subscribers.size) this.#retire(stream, channel);
    if (stream.timer || stream.channels.length < 2) return;
    stream.timer = setTimeout(() => {
      delete stream.timer;
      this.#cutover(stream);
    }, this.#quietMs + 1);
  }

  /** Splice observers of older channels onto the target, then close the older channels. */
  #cutover(stream: Stream) {
    const target = stream.channels.at(-1);
    if (!target?.attached || stream.channels.length < 2) return;
    const now = performance.now();
    for (const channel of stream.channels.slice(0, -1)) {
      if (!channel.subscribers.size) {
        this.#retire(stream, channel);
        continue;
      }
      // Both snapshots must have arrived: a target's snapshot is never delivered to observers moved onto it.
      if (!target.started || !channel.started) continue;
      const skipping = [...channel.subscribers].some((subscriber) => subscriber.skip);
      const alignment = skipping ? undefined : this.#alignment(channel, target, now);
      if (alignment) {
        this.#splice(stream, channel, target, alignment);
        continue;
      }
      if (now >= Math.max(channel.startedAt, target.startedAt) + this.#maxHandoffMs) {
        for (const subscriber of Array.from(channel.subscribers)) this.#resync(stream, subscriber);
        this.#retire(stream, channel);
      }
    }
    this.#scheduleCutover(stream);
  }

  /** Where `channel` and `target` carry the same PTY byte boundary, if known yet. */
  #alignment(channel: Channel, target: Channel, now: number): Alignment | undefined {
    // Both quiet: core fanned the same output to both and everything has been pulled, so their ends coincide.
    if (now >= Math.max(channel.lastEventAt, target.lastEventAt) + this.#quietMs)
      return { olderAt: channel.received, newerAt: target.received };
    if (!channel.log || !target.log) return undefined;
    const found = align(channel.log, target.log);
    return found === "ambiguous" ? undefined : found;
  }

  /** Move `channel`'s observers onto `target` so they continue exactly where `channel` left them. */
  #splice(stream: Stream, channel: Channel, target: Channel, { olderAt, newerAt }: Alignment) {
    // `channel.received` (everything its observers have) is the same PTY position as `resumeAt` on the target.
    const resumeAt = newerAt + (channel.received - olderAt);
    const ahead =
      resumeAt > target.received
        ? channel.log?.bytes(olderAt + (target.received - newerAt), channel.received)
        : undefined;
    const behind =
      resumeAt < target.received ? target.log?.bytes(resumeAt, target.received) : undefined;
    for (const subscriber of Array.from(channel.subscribers)) {
      this.#assign(subscriber, target);
      if (subscriber.lagging) continue;
      if (ahead) subscriber.skip = ahead;
      if (behind) this.#deliver(subscriber, { kind: "data", data: behind });
    }
    this.#retire(stream, channel);
  }

  /** Reset an observer's screen and give it a fresh snapshot: the target's own, or a channel of its own. */
  #resync(stream: Stream, subscriber: Subscriber) {
    if (subscriber.ended) return;
    this.#resyncs += 1;
    delete subscriber.skip;
    this.#deliver(subscriber, RESET);
    const target = stream.channels.at(-1);
    if (target?.started && target.log?.start === 0 && target !== subscriber.channel) {
      this.#assign(subscriber, target);
      this.#deliver(subscriber, { kind: "data", data: target.log.bytes() });
      return;
    }
    subscriber.channel?.subscribers.delete(subscriber);
    delete subscriber.channel;
    this.#join(stream, subscriber);
  }

  #retire(stream: Stream, channel: Channel) {
    const index = stream.channels.indexOf(channel);
    if (index >= 0) stream.channels.splice(index, 1);
    channel.controller.abort();
    this.#syncLogs(stream);
    // A pump paused on backpressure sees its abort once woken; the others go back to waiting.
    for (const resolve of stream.paused.splice(0)) resolve();
  }

  /** Keep recent bytes of every channel while a cutover is pending, and none otherwise. */
  #syncLogs(stream: Stream) {
    const pending = stream.channels.length > 1;
    for (const channel of stream.channels) {
      if (!pending) delete channel.log;
      else channel.log ??= new ByteLog(channel.received, SPLICE_LOG_BYTES);
    }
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
    if (!channel?.send || (lease.expected && !sameRoute(channel.route, lease.expected)))
      return false;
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

  /** Data from the subscriber's channel: drop bytes it already has, stop feeding it while it lags. */
  #deliverData(stream: Stream, subscriber: Subscriber, data: Uint8Array) {
    if (subscriber.lagging || subscriber.ended) return;
    let rest = data;
    if (subscriber.skip) {
      const length = Math.min(subscriber.skip.byteLength, rest.byteLength);
      if (!sameBytes(subscriber.skip.subarray(0, length), rest.subarray(0, length))) {
        // The channels diverged after the splice: the observer's screen can no longer be trusted.
        this.#resync(stream, subscriber);
        return;
      }
      const skip = subscriber.skip.subarray(length);
      if (skip.byteLength) subscriber.skip = skip;
      else delete subscriber.skip;
      rest = rest.subarray(length);
      if (!rest.byteLength) return;
    }
    if (subscriber.queuedBytes > this.#highWaterBytes && this.#othersKeepUp(stream, subscriber)) {
      subscriber.lagging = true;
      delete subscriber.skip;
      this.#resume(stream);
      return;
    }
    this.#deliver(subscriber, { kind: "data", data: rest });
  }

  #othersKeepUp(stream: Stream, subscriber: Subscriber) {
    for (const other of stream.subscribers)
      if (
        other !== subscriber &&
        !other.lagging &&
        !other.ended &&
        other.queuedBytes <= this.#highWaterBytes
      )
        return true;
    return false;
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
          if (subscriber.stream) this.#resume(subscriber.stream);
        }
        yield next;
        continue;
      }
      if (subscriber.lagging && !subscriber.ended && subscriber.stream) {
        // Drained after lagging: catch up through a fresh snapshot instead of the bytes it missed.
        subscriber.lagging = false;
        this.#resync(subscriber.stream, subscriber);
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
