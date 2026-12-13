// Public engine contract and internal worker-pool bookkeeping for the local terminal engine (engine.ts).
import type { KittyImagePixels, OutputTrace, ToWorker } from "./protocol.ts";
import {
  BACKGROUND_SCROLLBACK_BYTES,
  BACKGROUND_SCROLLBACK_LINES,
  RECENT_SCROLLBACK_BYTES,
  RECENT_SCROLLBACK_LINES,
} from "./vt.ts";

/** Main-thread worker port: adapted separately by browser Worker and Node worker_threads. */
export interface WorkerPort {
  postMessage(message: ToWorker, transfer?: Transferable[]): void;
  listen(handler: (message: unknown) => void): void;
  terminate(): void;
}

/** Scrollback retention tier: 10,000 lines / 10 MB for visible/recent terminals, 2,000 lines / 2 MB for background terminals. */
export type HistoryTier = "recent" | "background";

export type EngineEvent =
  /** Screen switched to a new SAB for this terminal (after mount, grid capacity overflow, or rebuild). Old buffer stops updating. */
  | { readonly kind: "screen"; readonly id: string; readonly buffer: SharedArrayBuffer }
  | {
      readonly kind: "tracedFrame";
      readonly id: string;
      readonly frame: number;
      readonly traces: readonly number[];
    }
  | { readonly kind: "title"; readonly id: string; readonly title: string }
  | { readonly kind: "bell"; readonly id: string }
  /** Pixels of a kitty image placed on this terminal's screen (SIGO-304); see `KittyImagePixels` for cache pruning. */
  | ({ readonly kind: "image"; readonly id: string } & KittyImagePixels)
  /**
   * The VT answered a program query (SIGO-353, kitty graphics `ESC _ G ... ESC \\` only). Callers forward it upstream only while holding input
   * control; an observer's answers are dropped.
   */
  | { readonly kind: "answer"; readonly id: string; readonly data: Uint8Array<ArrayBuffer> }
  | {
      readonly kind: "clipboard";
      readonly id: string;
      readonly target: "standard" | "selection" | "primary";
      readonly text: string;
    }
  /**
   * Worker was recreated after hitting the memory limit or crashing: these terminals were remounted blank at their previous dimensions;
   * callers must re-stream (fetch a fresh full screen from core and resume byte stream). In-flight history/search requests fail.
   */
  | {
      readonly kind: "remount";
      readonly ids: readonly string[];
      readonly reason: "memory" | "crash";
    };

export interface EngineOptions {
  /** Compiled wasm build of libghostty-vt (`@sigo/terminal-vt/ghostty-vt.wasm`). */
  readonly module: WebAssembly.Module;
  /** Spawn a parser worker (entrypoint calls `startVtWorker`). */
  readonly spawn: () => WorkerPort;
  /**
   * Parser workers started up front, 1-2; defaults to 1. The pool grows to {@link MAX_PARSER_WORKERS} on its own once more than
   * {@link MOUNTS_PER_WORKER_LIMIT} terminals are mounted or output stays above {@link HIGH_THROUGHPUT_BYTES_PER_SECOND}.
   */
  readonly workers?: number;
  /** Monotonic clock (ms) for throughput windows; defaults to `performance.now`. Tests inject a fake clock. */
  readonly now?: () => number;
  /** Wasm memory limit per worker (bytes); exceeding it triggers recreation. Defaults to 512 MiB. */
  readonly memoryLimitBytes?: number;
  readonly onEvent?: (event: EngineEvent) => void;
}

/** Grid in cells. */
export interface GridSize {
  readonly cols: number;
  readonly rows: number;
}

export interface MountOptions {
  readonly cols: number;
  readonly rows: number;
  readonly history?: HistoryTier;
  readonly trackOutputCwd?: boolean | undefined;
  /**
   * Layout-predicted target grid (ADR-0049 decision 4). The first screen SAB is sized exactly to this hint, without headroom,
   * even when the mount grid is the larger unheld `200x120`: a blank oversized grid is not published, and the SAB grows only
   * when output arrives before Presize shrinks the grid. The worker still replaces the SAB with a compact one once the grid
   * shrinks below half of its capacity.
   */
  readonly sizeHint?: GridSize | undefined;
  /**
   * Hidden pane whose grid is not the pane's yet (SIGO-524 follow-up M1): unless the grid fits `sizeHint`, output is parsed but the
   * screen is not captured until the first resize (Presize), {@link TerminalEngine.capture}, or a 30 s fallback. A capture at the
   * core's unheld 200x120 grid keeps about 2.5 MiB of wasm memory per terminal for good.
   */
  readonly deferCapture?: boolean | undefined;
}

export interface WriteOptions {
  /** Transfer exclusive ArrayBuffer zero-copy when the caller will not reuse these bytes, avoiding structured clone across workers. */
  readonly transfer?: boolean;
  readonly traces?: readonly number[];
}

export function send(port: WorkerPort, message: ToWorker): void {
  port.postMessage(message);
}

export function writeMessage(
  id: string,
  bytes: Uint8Array,
  traces: readonly OutputTrace[] | undefined,
): ToWorker {
  return traces ? { t: "write", id, bytes, traces } : { t: "write", id, bytes };
}

export const DEFAULT_MEMORY_LIMIT_BYTES: number = 512 * 1024 * 1024;

/** Upper bound of the elastic parser worker pool (ADR-0049 decision 5). */
export const MAX_PARSER_WORKERS = 2;
/** Mounting more terminals than this while running one worker adds the second worker. */
export const MOUNTS_PER_WORKER_LIMIT = 32;
/** Engine-wide output rate that counts as high throughput when sustained for {@link HIGH_THROUGHPUT_WINDOWS} windows. */
export const HIGH_THROUGHPUT_BYTES_PER_SECOND: number = 1024 * 1024;
/** Length of one throughput measurement window (ms). */
export const THROUGHPUT_WINDOW_MS = 1000;
/** Consecutive windows at or above the threshold before the pool grows (a single burst does not). */
export const HIGH_THROUGHPUT_WINDOWS = 2;

export interface Pending {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

export interface Slot {
  port: WorkerPort;
  readonly ids: Set<string>;
  readonly pending: Map<number, Pending>;
}

export interface TerminalState {
  slot: Slot;
  cols: number;
  rows: number;
  history: HistoryTier;
  buffer: SharedArrayBuffer | undefined;
  /** Cell size in device pixels (0 = unknown), resent after a worker rebuild. */
  cellWidth: number;
  cellHeight: number;
}

export function scrollbackBudgetOf(tier: HistoryTier): {
  readonly lines: number;
  readonly maxBytes: number;
} {
  return tier === "recent"
    ? { lines: RECENT_SCROLLBACK_LINES, maxBytes: RECENT_SCROLLBACK_BYTES }
    : { lines: BACKGROUND_SCROLLBACK_LINES, maxBytes: BACKGROUND_SCROLLBACK_BYTES };
}

/** In-flight request aborted by worker recreation. */
export class EngineRebuilt extends Error {
  constructor() {
    super("Parser worker was recreated before the request finished.");
    this.name = "EngineRebuilt";
  }
}
