import { receiveFromWorker } from "./engine-messages.ts";
import {
  DEFAULT_MEMORY_LIMIT_BYTES,
  EngineRebuilt,
  HIGH_THROUGHPUT_BYTES_PER_SECOND,
  HIGH_THROUGHPUT_WINDOWS,
  MAX_PARSER_WORKERS,
  MOUNTS_PER_WORKER_LIMIT,
  THROUGHPUT_WINDOW_MS,
  scrollbackBudgetOf,
  send,
  type EngineEvent,
  type EngineOptions,
  type HistoryTier,
  type MountOptions,
  type Slot,
  type TerminalState,
  type WorkerPort,
  type WriteOptions,
} from "./engine-types.ts";
import { drainWrites, type PendingWrite } from "./engine-writes.ts";
// Local terminal engine (ADR-0028): main-thread parser worker pool. Exposes only mount/unmount, byte feeding, per-terminal screen SAB,
// scrollback reads, search, and events. React-free; platform differences (how workers are spawned) are provided via `spawn`.
import {
  parseFromWorker,
  parseHistory,
  parseSearchResult,
  parseStats,
  type FromWorker,
  type ToWorker,
  type WorkerStats,
} from "./protocol.ts";
import { type StampedHistory, type StampedSearch } from "./vt.ts";

export type { KittyImagePixels } from "./protocol.ts";
export {
  DEFAULT_MEMORY_LIMIT_BYTES,
  EngineRebuilt,
  HIGH_THROUGHPUT_BYTES_PER_SECOND,
  HIGH_THROUGHPUT_WINDOWS,
  MAX_PARSER_WORKERS,
  MOUNTS_PER_WORKER_LIMIT,
  THROUGHPUT_WINDOW_MS,
} from "./engine-types.ts";
export type {
  EngineEvent,
  EngineOptions,
  GridSize,
  HistoryTier,
  MountOptions,
  WorkerPort,
  WriteOptions,
} from "./engine-types.ts";

export class TerminalEngine {
  readonly #options: EngineOptions;
  readonly #memoryLimit: number;
  readonly #slots: Slot[] = [];
  readonly #terminals = new Map<string, TerminalState>();
  /**
   * Bytes queued in the current turn per terminal before posting to workers (SIGO-296): data channel messages often carry
   * a dozen output chunks for the same terminal, and posting each individually would flood workers with 10k+ messages/sec.
   * Coalesced into one message per terminal at microtask end; other operations flush queued writes first to preserve ordering.
   */
  readonly #writes = new Map<string, PendingWrite[]>();
  #writesQueued = false;
  #priorityId: string | undefined;
  #prioritySlot: Slot | undefined;
  #nextRequest = 1;
  #disposed = false;
  readonly #now: () => number;
  /** Current throughput window: start time (undefined before the first write), bytes so far, consecutive hot windows. */
  readonly #throughput: { start: number | undefined; bytes: number; hot: number } = {
    start: undefined,
    bytes: 0,
    hot: 0,
  };

  constructor(options: EngineOptions) {
    this.#options = options;
    this.#memoryLimit = options.memoryLimitBytes ?? DEFAULT_MEMORY_LIMIT_BYTES;
    this.#now = options.now ?? (() => performance.now());
    const requested = Math.floor(options.workers ?? 1);
    const count = Math.max(
      1,
      Math.min(MAX_PARSER_WORKERS, Number.isFinite(requested) ? requested : 1),
    );
    for (let index = 0; index < count; index += 1) this.#addWorker();
  }

  /** Number of running parser workers (1-2). */
  get workers(): number {
    return this.#slots.length;
  }

  #addWorker(): Slot {
    const slot: Slot = { port: this.#spawn(() => slot), ids: new Set(), pending: new Map() };
    this.#slots.push(slot);
    return slot;
  }

  /** Grow the pool to its upper bound; new mounts then land on the less loaded worker (existing terminals stay put). */
  #grow(): void {
    if (this.#disposed || this.#slots.length >= MAX_PARSER_WORKERS) return;
    this.#addWorker();
  }

  /** Count output bytes per window; grow the pool after sustained high-throughput windows. */
  #measure(bytes: number): void {
    if (this.#slots.length >= MAX_PARSER_WORKERS) return;
    const now = this.#now();
    const window = this.#throughput;
    window.start ??= now;
    const elapsed = now - window.start;
    if (elapsed >= THROUGHPUT_WINDOW_MS) {
      const rate = (window.bytes * 1000) / elapsed;
      window.hot = rate >= HIGH_THROUGHPUT_BYTES_PER_SECOND ? window.hot + 1 : 0;
      window.start = now;
      window.bytes = 0;
      if (window.hot >= HIGH_THROUGHPUT_WINDOWS) this.#grow();
    }
    window.bytes += bytes;
  }

  #spawn(slot: () => Slot): WorkerPort {
    const port = this.#options.spawn();
    port.listen((raw) => {
      const current = slot();
      if (current.port !== port) return; // Stale worker already replaced
      const message = parseFromWorker(raw);
      if (message) this.#receive(current, message);
    });
    send(port, {
      t: "init",
      module: this.#options.module,
      memoryLimitBytes: this.#memoryLimit,
    });
    return port;
  }

  #emit(event: EngineEvent) {
    this.#options.onEvent?.(event);
  }

  #receive(slot: Slot, message: FromWorker) {
    receiveFromWorker(slot, message, {
      slotOf: (id) => this.#terminals.get(id)?.slot,
      onScreen: (id, buffer) => {
        const state = this.#terminals.get(id);
        if (!state) return;
        state.buffer = buffer;
        this.#emit({ kind: "screen", id, buffer });
      },
      emit: (event) => this.#emit(event),
      rebuild: (target, reason) => this.#rebuild(target, reason),
    });
  }

  /** Replace this worker: terminate the old one, remount the same terminals at their previous sizes, and ask callers to re-stream. */
  #rebuild(slot: Slot, reason: "memory" | "crash") {
    if (this.#disposed) return;
    slot.port.terminate();
    for (const pending of slot.pending.values()) pending.reject(new EngineRebuilt());
    slot.pending.clear();
    slot.port = this.#spawn(() => slot);
    const ids = [...slot.ids];
    for (const id of ids) {
      const state = this.#terminals.get(id);
      if (!state) continue;
      state.buffer = undefined;
      const budget = scrollbackBudgetOf(state.history);
      send(slot.port, {
        t: "mount",
        id,
        cols: state.cols,
        rows: state.rows,
        scrollback: budget.lines,
        scrollbackBytes: budget.maxBytes,
        // The remount already runs at the current grid: size its SAB exactly.
        hint: { cols: state.cols, rows: state.rows },
      });
      if (state.cellWidth > 0 || state.cellHeight > 0)
        send(slot.port, {
          t: "cell",
          id,
          width: state.cellWidth,
          height: state.cellHeight,
        });
    }
    if (this.#prioritySlot === slot && this.#priorityId !== undefined)
      send(slot.port, { t: "priority", id: this.#priorityId });
    if (ids.length > 0) this.#emit({ kind: "remount", ids, reason });
  }

  /** Deliver queued bytes to their respective workers (one message per terminal, concatenated in arrival order; exclusive buffers transfer zero-copy). */
  #drainWrites(): void {
    this.#writesQueued = false;
    drainWrites(this.#writes, (id) => this.#terminals.get(id));
  }

  #state(id: string): TerminalState {
    const state = this.#terminals.get(id);
    if (!state) throw new Error(`Terminal ${id} is not mounted.`);
    return state;
  }

  #request<T>(
    slot: Slot,
    message: (req: number) => ToWorker,
    parse: (value: unknown) => T,
  ): Promise<T> {
    this.#drainWrites();
    const req = this.#nextRequest;
    this.#nextRequest += 1;
    return new Promise((resolve, reject) => {
      slot.pending.set(req, {
        resolve: (value) => {
          try {
            resolve(parse(value));
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        },
        reject,
      });
      send(slot.port, message(req));
    });
  }

  /** Mount a terminal (restarts at new dimensions if already mounted). Screen SAB arrives via `screen` event or `screen(id)`. */
  mount(
    id: string,
    { cols, rows, history = "recent", trackOutputCwd, sizeHint, deferCapture }: MountOptions,
  ): void {
    if (this.#disposed) throw new Error("Terminal engine has been disposed.");
    this.#drainWrites();
    const existing = this.#terminals.get(id);
    if (!existing && this.#terminals.size >= MOUNTS_PER_WORKER_LIMIT * this.#slots.length)
      this.#grow();
    const slot =
      existing?.slot ??
      this.#slots.reduce((best, candidate) =>
        candidate.ids.size < best.ids.size ? candidate : best,
      );
    slot.ids.add(id);
    const cellWidth = existing?.cellWidth ?? 0;
    const cellHeight = existing?.cellHeight ?? 0;
    this.#terminals.set(id, {
      slot,
      cols,
      rows,
      history,
      buffer: undefined,
      cellWidth,
      cellHeight,
    });
    const budget = scrollbackBudgetOf(history);
    send(slot.port, {
      t: "mount",
      id,
      cols,
      rows,
      scrollback: budget.lines,
      scrollbackBytes: budget.maxBytes,
      ...(trackOutputCwd && { trackOutputCwd }),
      ...(sizeHint && { hint: { cols: sizeHint.cols, rows: sizeHint.rows } }),
      ...(deferCapture && { deferCapture }),
    });
    if (cellWidth > 0 || cellHeight > 0)
      send(slot.port, { t: "cell", id, width: cellWidth, height: cellHeight });
  }

  /** End a deferred capture now (the pane is shown, or its layout size was applied at the current grid). */
  capture(id: string): void {
    const state = this.#terminals.get(id);
    if (!state) return;
    this.#drainWrites();
    send(state.slot.port, { t: "capture", id });
  }

  unmount(id: string): void {
    const state = this.#terminals.get(id);
    if (!state) return;
    this.#drainWrites();
    if (this.#priorityId === id) {
      this.#priorityId = undefined;
      this.#prioritySlot = undefined;
    }
    this.#terminals.delete(id);
    state.slot.ids.delete(id);
    send(state.slot.port, { t: "unmount", id });
  }

  /** Mark the focused/interactive terminal so its parser worker prioritizes it over flooding terminals in the same worker (SIGO-323). */
  setPriority(id: string | undefined): void {
    if (this.#disposed) return;
    const nextState = id !== undefined ? this.#terminals.get(id) : undefined;
    const nextId = nextState ? id : undefined;
    const nextSlot = nextState?.slot;
    if (this.#priorityId === nextId && this.#prioritySlot === nextSlot) return;
    if (this.#prioritySlot && this.#prioritySlot !== nextSlot)
      send(this.#prioritySlot.port, { t: "priority", id: null });
    this.#priorityId = nextId;
    this.#prioritySlot = nextSlot;
    if (nextSlot) send(nextSlot.port, { t: "priority", id: nextId ?? null });
  }

  /**
   * Feed terminal bytes from core (pass `transfer: true` with an exclusive ArrayBuffer for zero-copy transfer).
   * Multiple chunks for the same terminal in one turn coalesce into a single worker message; workers slice into <=64 KB chunks and round-robin across terminals.
   */
  write(id: string, bytes: Uint8Array, options?: WriteOptions): void {
    if (!this.#terminals.has(id) || bytes.byteLength === 0) return;
    this.#measure(bytes.byteLength);
    const transfer = options?.transfer === true;
    const traces = options?.traces;
    const entry = traces ? { bytes, transfer, traces } : { bytes, transfer };
    const parts = this.#writes.get(id);
    if (parts) parts.push(entry);
    else this.#writes.set(id, [entry]);
    if (this.#writesQueued) return;
    this.#writesQueued = true;
    queueMicrotask(() => {
      if (this.#writesQueued) this.#drainWrites();
    });
  }

  resize(id: string, cols: number, rows: number): void {
    this.#drainWrites();
    const state = this.#state(id);
    state.cols = cols;
    state.rows = rows;
    send(state.slot.port, { t: "resize", id, cols, rows });
  }

  /** Cell size in device pixels (0 = unknown): kitty placements convert between image pixels and cells with it (SIGO-304). */
  setCellSize(id: string, width: number, height: number): void {
    const state = this.#terminals.get(id);
    if (!state) return;
    const nextWidth = Math.max(0, Math.min(0xffff, Math.round(width) || 0));
    const nextHeight = Math.max(0, Math.min(0xffff, Math.round(height) || 0));
    if (state.cellWidth === nextWidth && state.cellHeight === nextHeight) return;
    this.#drainWrites();
    state.cellWidth = nextWidth;
    state.cellHeight = nextHeight;
    send(state.slot.port, { t: "cell", id, width: nextWidth, height: nextHeight });
  }

  setHistory(id: string, tier: HistoryTier): void {
    this.#drainWrites();
    const state = this.#state(id);
    if (state.history === tier) return;
    state.history = tier;
    const budget = scrollbackBudgetOf(tier);
    send(state.slot.port, {
      t: "scrollback",
      id,
      lines: budget.lines,
      maxBytes: budget.maxBytes,
    });
  }

  /** Current screen SAB (read via `ScreenRows`); undefined before arrival or during rebuild. */
  screen(id: string): SharedArrayBuffer | undefined {
    return this.#terminals.get(id)?.buffer;
  }

  /** Fetch `count` scrollback lines starting at `start` (0 = oldest), packed in screen format with the SAB frame and scrollback count at read time. */
  history(id: string, start: number, count: number): Promise<StampedHistory> {
    return this.#request(
      this.#state(id).slot,
      (req) => ({ t: "history", id, req, start, count }),
      parseHistory,
    );
  }

  search(
    id: string,
    needle: string,
    { caseSensitive = false, limit = 1000 }: { caseSensitive?: boolean; limit?: number } = {},
  ): Promise<StampedSearch> {
    return this.#request(
      this.#state(id).slot,
      (req) => ({ t: "search", id, req, needle, caseSensitive, limit }),
      parseSearchResult,
    );
  }

  /** Wait until all workers have processed delivered bytes and published to SABs. */
  async flush(): Promise<void> {
    await Promise.all(
      this.#slots.map((slot) =>
        this.#request(
          slot,
          (req) => ({ t: "flush", req }),
          () => undefined,
        ),
      ),
    );
  }

  /** Per-worker wasm memory and terminal count. */
  stats(): Promise<WorkerStats[]> {
    return Promise.all(
      this.#slots.map((slot) => this.#request(slot, (req) => ({ t: "stats", req }), parseStats)),
    );
  }

  dispose(): void {
    this.#disposed = true;
    this.#writes.clear();
    for (const slot of this.#slots) {
      slot.port.terminate();
      for (const pending of slot.pending.values()) pending.reject(new EngineRebuilt());
      slot.pending.clear();
    }
    this.#terminals.clear();
  }
}

/** Create a local terminal engine: starts one parser worker (elastic up to two), each loading the same wasm module. */
export function createTerminalEngine(options: EngineOptions): TerminalEngine {
  return new TerminalEngine(options);
}
