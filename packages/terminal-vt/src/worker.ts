// Parser worker: hosts multiple terminals in one wasm instance, feeds bytes, captures screens into each terminal's SAB, and forwards events (ADR-0028).
// Platform-independent: browser Worker and Node worker_threads both connect via WorkerScope.
import { INFO, PLACEMENT, PLACEMENT_WORDS, modeBit } from "./layout.ts";
import { parseToWorker, type FromWorker, type ToWorker } from "./protocol.ts";
import { ScreenWriter } from "./screen.ts";
import {
  createVtRuntime,
  WRITE_SLICE_BYTES,
  type ScreenStamp,
  type VtRuntime,
  type VtTerminal,
} from "./vt.ts";

/** Worker-side messaging endpoint. */
export interface WorkerScope {
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
  onMessage(handler: (message: unknown) => void): void;
}

/** Maximum duration to hold screen publishes while synchronized output (DEC 2026) is active; publishes normally on timeout (matches host behavior). */
export const SYNC_OUTPUT_TIMEOUT_MS = 1000;
/** Threshold for idle or focused interactive small writes: parsed and published synchronously without extra macrotask hops when the terminal has no backlog. */
const IMMEDIATE_WRITE_BYTES = 4 * 1024;
/**
 * Minimum interval between SAB publishes for a terminal during continuous output or backlog (~120Hz frame period; SIGO-296 & SIGO-323).
 * Publishes immediately once the interval has elapsed (echo, first chunk after idle) or for focused small packets;
 * unfocused continuous output within the interval coalesces at the end of the interval.
 */
export const PUBLISH_INTERVAL_MS = 8;
/** Max 64 KiB slices fed consecutively per pump turn when a single terminal has an exclusive backlog, reducing scheduling overhead without starving control messages. */
const PUMP_MAX_SLICES_PER_TURN = 4;
/** Time budget (ms) per pump turn for consecutive slice feeding before yielding to the event loop. */
const PUMP_SLICE_BUDGET_MS = 2;

interface Mounted {
  readonly vt: VtTerminal;
  screen: ScreenWriter;
  readonly queue: Uint8Array[];
  queued: number;
  /** Diagnostics only: marks waiting for their bytes to be parsed, then for a frame to be published. */
  traceWrites?: { id: number; remaining: number }[] | undefined;
  traces?: number[] | undefined;
  dirty: boolean;
  /** Timestamp when synchronized output began; undefined when inactive. */
  heldSince: number | undefined;
  /** Dirty rows were consumed during synchronized output; requires a full screen publish once released. */
  needsFull: boolean;
  /** Timestamp of the last publish (`clock.now()`); coalescing interval is measured from here. */
  publishedAt: number;
  /** Kitty images whose pixels were sent, by image id -> generation; pruned to the placed set on every publish (SIGO-304). */
  readonly images: Map<number, number>;
  /**
   * No output fed yet. A blank grid larger than the hinted SAB (the unheld 200x120 before Presize) is not published, so the
   * SAB only grows once real output needs the larger grid (ADR-0047 decision 4).
   */
  pristine: boolean;
  /**
   * Hidden mount not yet at its pane's grid (the core's unheld 200x120 before Presize): captures wait for the first resize, an
   * explicit `capture`, or {@link DEFERRED_CAPTURE_MAX_MS}. A capture at that grid leaves about 2.5 MiB of wasm pages per terminal
   * that wasm memory never returns (SIGO-524 follow-up M1). Bytes are still parsed and events still flow.
   */
  deferred: ReturnType<typeof setTimeout> | undefined;
}

/** Longest a hidden mount's capture is deferred when neither Presize nor showing the pane releases it. */
export const DEFERRED_CAPTURE_MAX_MS = 30_000;

/** Image id -> generation referenced by packed placements. */
function placedImages(placements: Uint32Array): Map<number, number> {
  const placed = new Map<number, number>();
  for (let base = 0; base + PLACEMENT_WORDS <= placements.length; base += PLACEMENT_WORDS)
    placed.set(
      placements[base + PLACEMENT.image] ?? 0,
      placements[base + PLACEMENT.generation] ?? 0,
    );
  return placed;
}

/** Pad screen buffer capacity relative to grid size so small window resizes avoid reallocating the SAB. */
function capacity(value: number): number {
  return Math.ceil((value * 5) / 4 / 8) * 8;
}

/** A shrink to a grid covering less than this share of the SAB's cell capacity reallocates a compact SAB (ADR-0047 decision 4). */
export const SCREEN_SHRINK_RATIO = 0.5;
/** SABs at or below this cell capacity are already compact and never shrink further. */
export const SCREEN_COMPACT_FLOOR_CELLS: number = 80 * 24;

/**
 * First SAB capacity: hinted mounts get exactly the layout-predicted grid, even when the mount grid is the larger unheld
 * 200x120 (a later publish grows the SAB if output arrives before Presize); unhinted mounts pad the grid.
 */
function initialCapacity(
  cols: number,
  rows: number,
  hint: { readonly cols: number; readonly rows: number } | undefined,
): readonly [number, number] {
  if (!hint) return [capacity(cols), capacity(rows)];
  return [hint.cols, hint.rows];
}

/**
 * Compact capacity for a grid that fits `screen`, or undefined when the SAB should stay: the grid must cover less than
 * {@link SCREEN_SHRINK_RATIO} of a capacity above the floor, and the padded compact capacity must actually be smaller
 * (padding small grids to multiples of 8 can leave them under half of their own fresh capacity).
 */
function compactCapacity(
  screen: ScreenWriter,
  cols: number,
  rows: number,
): readonly [number, number] | undefined {
  const cells = screen.capCols * screen.capRows;
  if (cells <= SCREEN_COMPACT_FLOOR_CELLS || cols * rows >= cells * SCREEN_SHRINK_RATIO)
    return undefined;
  const compactCols = Math.min(capacity(cols), screen.capCols);
  const compactRows = Math.min(capacity(rows), screen.capRows);
  return compactCols * compactRows < cells ? [compactCols, compactRows] : undefined;
}

/** Clock used for coalescing intervals; tests inject a fake clock so interval expiry is deterministic rather than wall-clock timed. */
export interface PublishClock {
  now(): number;
}

export function startVtWorker(scope: WorkerScope, clock: PublishClock = performance): void {
  let runtime: VtRuntime | undefined;
  let memoryLimit = Number.POSITIVE_INFINITY;
  let stopped = false;
  const early: ToWorker[] = [];
  const terminals = new Map<string, Mounted>();
  const flushes: number[] = [];
  let priorityId: string | undefined;
  let scheduled = false;
  /** Timer for deferred publish at the end of the coalescing interval. */
  let deferred: ReturnType<typeof setTimeout> | undefined;
  const yielder = new MessageChannel();
  yielder.port1.addEventListener("message", () => {
    scheduled = false;
    pump();
  });
  yielder.port1.start();

  const post = (message: FromWorker, transfer?: Transferable[]) =>
    scope.postMessage(message, transfer);

  function schedule() {
    if (scheduled || stopped) return;
    scheduled = true;
    yielder.port2.postMessage(0);
  }

  function checkMemory(): boolean {
    if (stopped) return true;
    if (!runtime || runtime.memoryBytes <= memoryLimit) return false;
    stopped = true;
    post({ t: "overflow", memoryBytes: runtime.memoryBytes });
    return true;
  }

  function scheduleDeferred(due: number) {
    if (deferred !== undefined || stopped) return;
    deferred = setTimeout(
      () => {
        deferred = undefined;
        pump();
      },
      Math.max(0, due),
    );
  }

  function publish(id: string, entry: Mounted, force = false, stampPublishTime = true) {
    if (!entry.dirty && !force) return;
    entry.dirty = false;
    if (entry.deferred) {
      entry.needsFull = true;
      postEvents(id, entry);
      return;
    }
    const frame = entry.vt.capture(force || entry.needsFull);
    const held = (frame.info[INFO.modes] ?? 0) & modeBit(2026);
    if (held && !force) {
      entry.heldSince ??= Date.now();
      if (Date.now() - entry.heldSince < SYNC_OUTPUT_TIMEOUT_MS) {
        entry.needsFull = true;
        return;
      }
    } else entry.heldSince = undefined;
    const grow = !entry.screen.fits(frame.cols, frame.rows);
    if (grow && entry.pristine) {
      // Blank oversized grid: wait for Presize or the first output, then publish the whole frame.
      entry.needsFull = true;
      return;
    }
    const compact = grow ? undefined : compactCapacity(entry.screen, frame.cols, frame.rows);
    if (grow || compact) {
      entry.screen = new ScreenWriter(...(compact ?? [capacity(frame.cols), capacity(frame.rows)]));
      // The reader drops kitty pixels with the old SAB: resend them with the new one.
      entry.images.clear();
      post({ t: "screen", id, buffer: entry.screen.buffer });
      publish(id, entry, true, stampPublishTime);
      return;
    }
    if (entry.needsFull && !frame.full) {
      entry.needsFull = false;
      publish(id, entry, true, stampPublishTime);
      return;
    }
    entry.needsFull = false;
    const events = entry.vt.takeEvents();
    const placed = placedImages(frame.placements);
    const published = entry.screen.publish(frame, entry.vt.title);
    if (stampPublishTime) entry.publishedAt = clock.now();
    if (entry.traces) {
      post({ t: "tracedFrame", id, frame: published, traces: entry.traces });
      entry.traces = undefined;
    }
    sendImages(id, entry, placed, published);
    postEvents(id, entry, events);
  }

  function postEvents(id: string, entry: Mounted, events = entry.vt.takeEvents()) {
    for (const event of events) {
      if (event.kind === "bell") post({ t: "bell", id });
      else if (event.kind === "title") post({ t: "title", id, title: event.title });
      else post({ t: "clipboard", id, target: event.target, text: event.text });
    }
  }

  /** End a deferred capture: publish the whole screen at the current grid. */
  function release(id: string, entry: Mounted) {
    if (entry.deferred === undefined) return;
    clearTimeout(entry.deferred);
    entry.deferred = undefined;
    entry.dirty = true;
    publish(id, entry, true);
  }

  /** Send pixels for placed images the reader does not have yet; forget images no longer placed so a later placement resends them. */
  function sendImages(id: string, entry: Mounted, placed: Map<number, number>, frame: number) {
    for (const image of entry.images.keys()) if (!placed.has(image)) entry.images.delete(image);
    for (const [image, generation] of placed) {
      if (entry.images.get(image) === generation) continue;
      const pixels = entry.vt.image(image);
      if (!pixels || pixels.width === 0 || pixels.height === 0) continue;
      entry.images.set(image, pixels.generation);
      post(
        {
          t: "image",
          id,
          image,
          generation: pixels.generation,
          frame,
          width: pixels.width,
          height: pixels.height,
          imageWidth: pixels.imageWidth,
          imageHeight: pixels.imageHeight,
          rgba: pixels.rgba,
        },
        [pixels.rgba.buffer],
      );
    }
  }

  /** Publish when the focused terminal drains or the publish interval has elapsed; coalesce unfocused continuous output across the interval. */
  function maybePublish(id: string, entry: Mounted, isPriority: boolean) {
    if (!entry.dirty) return;
    if (
      (isPriority && entry.queued === 0) ||
      clock.now() - entry.publishedAt >= PUBLISH_INTERVAL_MS
    )
      publish(id, entry);
  }

  /** Feed bytes and forward any query answers they produced right away (SIGO-353): a program waits on them, so they skip frame coalescing. */
  function write(id: string, entry: Mounted, bytes: Uint8Array) {
    entry.pristine = false;
    entry.vt.write(bytes);
    entry.screen.countBytes(bytes.length);
    if (entry.traceWrites) {
      for (const mark of entry.traceWrites) mark.remaining -= bytes.length;
      let ready = entry.traceWrites[0];
      while (ready && ready.remaining <= 0) {
        (entry.traces ??= []).push(ready.id);
        entry.traceWrites.shift();
        ready = entry.traceWrites[0];
      }
      if (entry.traceWrites.length === 0) entry.traceWrites = undefined;
    }
    for (const data of entry.vt.takeAnswers()) post({ t: "answer", id, data }, [data.buffer]);
  }

  /** Feed up to `budget` bytes of backlog to a terminal. */
  function feed(id: string, entry: Mounted, budget: number) {
    while (budget > 0 && entry.queue.length > 0) {
      const head = entry.queue[0];
      if (!head) break;
      const part = head.byteLength <= budget ? head : head.subarray(0, budget);
      write(id, entry, part);
      budget -= part.byteLength;
      entry.queued -= part.byteLength;
      if (part === head) entry.queue.shift();
      else entry.queue[0] = head.subarray(part.byteLength);
      entry.dirty = true;
    }
  }

  /** Process focused and small-queue terminals before bulk flooding terminals; coalesce continuous output by interval, and publish all remaining on flush. */
  function pump() {
    if (stopped || !runtime) return;
    const priorityEntries: [string, Mounted][] = [];
    const smallEntries: [string, Mounted][] = [];
    const bulkEntries: [string, Mounted][] = [];

    for (const pair of terminals) {
      const [id, entry] = pair;
      if (entry.queue.length === 0 && !entry.dirty) continue;
      if (id === priorityId) priorityEntries.push(pair);
      else if (entry.queued <= WRITE_SLICE_BYTES) smallEntries.push(pair);
      else bulkEntries.push(pair);
    }

    let pending = false;
    for (const [group, isPriority] of [
      [priorityEntries, true],
      [smallEntries, false],
    ] as const) {
      for (const [id, entry] of group) {
        feed(id, entry, WRITE_SLICE_BYTES);
        maybePublish(id, entry, isPriority);
        if (entry.queue.length > 0) pending = true;
      }
    }

    const soloBulk =
      priorityEntries.length === 0 && smallEntries.length === 0 && bulkEntries.length === 1;
    const maxSlices = soloBulk ? PUMP_MAX_SLICES_PER_TURN : 1;
    for (const [id, entry] of bulkEntries) {
      const startedAt = performance.now();
      for (let slice = 0; slice < maxSlices && entry.queue.length > 0; slice += 1) {
        feed(id, entry, WRITE_SLICE_BYTES);
        if (slice + 1 < maxSlices && performance.now() - startedAt >= PUMP_SLICE_BUDGET_MS) break;
      }
      maybePublish(id, entry, false);
      if (entry.queue.length > 0) pending = true;
    }

    if (checkMemory()) return;
    const flushing = !pending && flushes.length > 0;
    const now = clock.now();
    let due = Number.POSITIVE_INFINITY;
    for (const [id, entry] of terminals) {
      if (!entry.dirty) continue;
      const wait = entry.publishedAt + PUBLISH_INTERVAL_MS - now;
      if (flushing || wait <= 0) publish(id, entry);
      else due = Math.min(due, wait);
    }
    if (pending) schedule();
    else if (due !== Number.POSITIVE_INFINITY) scheduleDeferred(due);
    if (flushing) for (const req of flushes.splice(0)) post({ t: "reply", req, value: null });
  }

  function reply(req: number, run: () => unknown) {
    try {
      const value = run();
      const transfer =
        typeof value === "object" &&
        value !== null &&
        "cells" in value &&
        value.cells instanceof Uint32Array
          ? [
              value.cells.buffer,
              ...("extras" in value && value.extras instanceof Uint32Array
                ? [value.extras.buffer]
                : []),
            ]
          : [];
      post({ t: "reply", req, value }, transfer);
    } catch (error) {
      post({ t: "failed", req, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  /** SAB frame corresponding to the result; marked held when synchronized output holds publishing (dirty rows consumed before full redraw) so SAB lags behind terminal state. */
  function stamp(entry: Mounted): ScreenStamp {
    return {
      frame: entry.screen.frame,
      scrollback: entry.screen.scrollback,
      held: entry.needsFull,
    };
  }

  function mounted(id: string): Mounted {
    const entry = terminals.get(id);
    if (!entry) throw new Error(`Terminal ${id} is not mounted.`);
    return entry;
  }

  function handle(message: ToWorker) {
    if (stopped) return;
    if (!runtime) {
      early.push(message);
      return;
    }
    switch (message.t) {
      case "init":
        return;
      case "mount": {
        clearTimeout(terminals.get(message.id)?.deferred);
        terminals.get(message.id)?.vt.free();
        const vt = runtime.createTerminal(
          message.cols,
          message.rows,
          message.scrollback,
          message.trackOutputCwd,
          message.scrollbackBytes,
        );
        const screen = new ScreenWriter(
          ...initialCapacity(message.cols, message.rows, message.hint),
        );
        const entry: Mounted = {
          vt,
          screen,
          queue: [],
          queued: 0,
          dirty: true,
          heldSince: undefined,
          needsFull: false,
          publishedAt: Number.NEGATIVE_INFINITY,
          images: new Map(),
          pristine: true,
          deferred: undefined,
        };
        const { hint } = message;
        if (message.deferCapture && (!hint || message.cols > hint.cols || message.rows > hint.rows))
          entry.deferred = setTimeout(() => {
            if (terminals.get(message.id) === entry) release(message.id, entry);
          }, DEFERRED_CAPTURE_MAX_MS);
        terminals.set(message.id, entry);
        post({ t: "screen", id: message.id, buffer: screen.buffer });
        publish(message.id, entry, true, false);
        return;
      }
      case "unmount":
        if (priorityId === message.id) priorityId = undefined;
        clearTimeout(terminals.get(message.id)?.deferred);
        terminals.get(message.id)?.vt.free();
        terminals.delete(message.id);
        return;
      case "priority":
        priorityId = message.id ?? undefined;
        return;
      case "write": {
        const entry = terminals.get(message.id);
        if (!entry || message.bytes.byteLength === 0) return;
        if (message.traces)
          for (const { id, end } of message.traces)
            (entry.traceWrites ??= []).push({ id, remaining: entry.queued + end });
        // Parse and publish small echo packets synchronously for idle or focused terminals, avoiding extra macrotask hops and flood queuing;
        // small packets arriving for unfocused terminals within the publish interval still coalesce per PUBLISH_INTERVAL_MS.
        if (
          entry.queue.length === 0 &&
          message.bytes.byteLength <= IMMEDIATE_WRITE_BYTES &&
          (!scheduled || message.id === priorityId)
        ) {
          write(message.id, entry, message.bytes);
          entry.dirty = true;
          const wait = entry.publishedAt + PUBLISH_INTERVAL_MS - clock.now();
          if (message.id === priorityId || wait <= 0) publish(message.id, entry);
          else scheduleDeferred(wait);
          checkMemory();
          return;
        }
        entry.queue.push(message.bytes);
        entry.queued += message.bytes.byteLength;
        schedule();
        return;
      }
      case "resize": {
        const entry = terminals.get(message.id);
        if (!entry) return;
        entry.vt.resize(message.cols, message.rows);
        entry.dirty = true;
        if (entry.deferred) release(message.id, entry);
        else publish(message.id, entry);
        return;
      }
      case "capture": {
        const entry = terminals.get(message.id);
        if (entry) release(message.id, entry);
        return;
      }
      case "cell": {
        const entry = terminals.get(message.id);
        if (!entry) return;
        entry.vt.setCellSize(message.width, message.height);
        entry.dirty = true;
        publish(message.id, entry);
        return;
      }
      case "scrollback":
        terminals.get(message.id)?.vt.setScrollback(message.lines, message.maxBytes);
        return;
      case "history":
        return reply(message.req, () => {
          const entry = mounted(message.id);
          release(message.id, entry);
          // Feed and publish previously delivered bytes first: reading history consumes terminal dirty flags, and results must align with the same SAB frame.
          feed(message.id, entry, entry.queued);
          publish(message.id, entry);
          return { ...entry.vt.history(message.start, message.count), ...stamp(entry) };
        });
      case "search":
        return reply(message.req, () => {
          const entry = mounted(message.id);
          release(message.id, entry);
          // Matches cover all previously delivered bytes; coordinates reflect current terminal state, so publish first for the caller to align with the same frame (SIGO-287).
          feed(message.id, entry, entry.queued);
          publish(message.id, entry);
          return {
            ...entry.vt.search(message.needle, {
              caseSensitive: message.caseSensitive,
              limit: message.limit,
            }),
            ...stamp(entry),
          };
        });
      case "flush":
        flushes.push(message.req);
        schedule();
        return;
      case "stats":
        return reply(message.req, () => ({
          memoryBytes: runtime?.memoryBytes ?? 0,
          terminals: terminals.size,
        }));
    }
  }

  scope.onMessage((raw) => {
    if (stopped) return;
    const message = parseToWorker(raw);
    if (!message) {
      post({ t: "crash", reason: "Received an unrecognized message." });
      return;
    }
    if (message.t === "init") {
      memoryLimit = message.memoryLimitBytes;
      createVtRuntime(message.module).then(
        (created) => {
          runtime = created;
          post({ t: "ready" });
          for (const queued of early.splice(0)) {
            if (stopped) break;
            handle(queued);
          }
        },
        (error: unknown) =>
          post({ t: "crash", reason: error instanceof Error ? error.message : String(error) }),
      );
      return;
    }
    handle(message);
  });
}
