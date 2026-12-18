import type {
  CoreObservationRoute,
  CoreSession,
  CoreSessions,
  TerminalSizeChange,
} from "@sigo/environment/server";

import type { TerminalGrid, TerminalReference } from "../contract.ts";
import { observeTerminal, openActiveTerminal } from "../infrastructure/core-directory.ts";
import type { ByteLog } from "./stream-splice.ts";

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
export const QUIET_MS: number = 30;
export const MAX_HANDOFF_MS: number = 2_000;
/** Core `size` events for grids a lease sent this recently are echoes of its own resizes. */
export const OWN_SIZE_ECHO_MS: number = 2_000;
/** An observer with this much queued stops receiving and is resynced once drained. */
export const OBSERVER_HIGH_WATER_BYTES: number = 256 * 1024;
/** Recent bytes kept per channel while a cutover is pending, to align channels by content. */
export const SPLICE_LOG_BYTES: number = 256 * 1024;
/** Full terminal reset (RIS) sent ahead of a resync snapshot. */
export const RESET: TerminalStreamEvent = { kind: "data", data: new Uint8Array([0x1b, 0x63]) };

export interface Lease {
  grid: TerminalGrid;
  /** Grids this lease put on the PTY recently (attach and resizes), to tell core's echoes from foreign sizes. */
  readonly expected?: CoreObservationRoute;
  readonly sent: { grid: TerminalGrid; at: number }[];
  /** Display facts this lease reported, merged like core merges them, so a reopened active channel gets them again. */
  display?: Extract<TerminalStreamCommand, { kind: "facts" }>["display"];
  released: boolean;
  settle: () => void;
}

export interface Channel {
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

export interface Subscriber {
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

export interface Stream {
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

export function streamKey({ coreId, terminalId }: TerminalReference): string {
  return JSON.stringify([coreId, terminalId]);
}

export function sameGrid(a: TerminalGrid | undefined, b: TerminalGrid | undefined): boolean {
  return a?.cols === b?.cols && a?.rows === b?.rows;
}

export function sameRoute(a: CoreObservationRoute | undefined, b: CoreObservationRoute): boolean {
  return a?.pid === b.pid && a.createdMs === b.createdMs;
}
