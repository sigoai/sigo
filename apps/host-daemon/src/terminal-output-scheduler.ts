import {
  encodeTerminalRecord,
  encodeTerminalRecords,
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
  type DownstreamRecord,
} from "@sigo/terminals/contract";

import {
  clearMountQueue,
  createMountQueue,
  minDelay,
  releaseWaiters,
  takeRecords,
  waitQueueSpace,
  type MountQueue,
} from "./terminal-output-queue.ts";

// Downstream output scheduler for the terminal data channel (SIGO-323):
// 1. Short-window micro-batching (<= 1 ms or 64 KiB full); idle first packets and interactive echo flush at 0 ms.
// 2. Prioritizes focused and small packets; applies tight watermarks and 4 ms pacing to competing unfocused bulk
//    streams without blocking focused small packets or Relay-budgeted `immediate` items.
// 3. Strictly preserves order per `mountId`, supporting synchronous flush before `size`/`unmounted`, drop on `unmount`,
//    and cleanup on `dispose`.
// 4. Hidden mounts coalesce output for `HIDDEN_FLUSH_MS` (SIGO-524 follow-up C1): a hidden agent's spinner then costs one record per
//    window instead of one per tick. Showing the mount flushes at once; a full chunk, `immediate` items, and `flushMount` never wait.
//    Output right after a mount or a size change is not held either: it is the attach snapshot or the program's redraw, which the
//    client's first-screen and redraw waits time (<= 150 ms) before a switch.

const DEFAULT_BATCH_WINDOW_MS = 1;
const DEFAULT_BURST_IDLE_MS = 4;
const DEFAULT_MAX_BATCH_BYTES = 256 * 1024;
const DEFAULT_MOUNT_QUEUE_LIMIT_BYTES = 128 * 1024;
// Threshold for interactive small-packet queue-jumping (4 KiB), competing bulk pacing (4 ms),
// input yield window (16 ms), and focused self-bulk throttle-exemption window (50 ms).
const INTERACTIVE_BYTES = 4 * 1024;
const BULK_COMPETING_PACE_MS = 4;
const INTERACTIVE_YIELD_MS = 16;
const FOCUSED_BULK_WINDOW_MS = 50;
/** How long output of a hidden mount may wait so ticks coalesce into one record. */
export const HIDDEN_FLUSH_MS = 500;
/** After a mount or size change, hidden output flows unheld this long (attach snapshot, SIGWINCH redraw). */
export const HIDDEN_SETTLE_MS = 1000;

export interface OutputSchedulerOptions {
  send(bytes: Uint8Array, background: boolean): number;
  drained(): Promise<void>;
  highWaterBytes: number;
  bulkHighWaterBytes: number;
  maxChunkBytes?: number;
  maxBatchBytes?: number;
  batchWindowMs?: number;
  burstIdleMs?: number;
  mountQueueLimitBytes?: number;
}

/** Reason no flush occurred in a pass; `undefined` when data was sent. */
interface WaitState {
  readonly blockedByWater: boolean;
  readonly bypassDelayMs: number | undefined;
  readonly waterDelayMs: number | undefined;
}

export class TerminalOutputScheduler {
  readonly #options: OutputSchedulerOptions;
  readonly #maxChunkBytes: number;
  readonly #maxBatchBytes: number;
  readonly #batchWindowMs: number;
  readonly #burstIdleMs: number;
  readonly #mountQueueLimitBytes: number;
  readonly #queues = new Map<number, MountQueue>();
  /** Underlying terminal key for each registered mount (duplicate mounts of the same terminal in background Spaces do not throttle each other). */
  readonly #knownMounts = new Map<number, string>();
  /** Mounts whose pane is hidden on the client. */
  readonly #hidden = new Set<number>();
  /** Hidden mounts whose output flows unheld until this time (Date.now). */
  readonly #unheldUntil = new Map<number, number>();
  #focusedMountId: number | undefined;
  #focusedLastBulkAt = Number.NEGATIVE_INFINITY;
  #pendingBytes = 0;
  /** Incremented whenever pending bytes update via `send` or `notePending`, so `drained()` does not clear newer writes. */
  #pendingSeq = 0;
  #draining = false;
  #disposed = false;
  #batchTimer: ReturnType<typeof setTimeout> | undefined;
  #batchTimerAt = Number.POSITIVE_INFINITY;
  #bulkResumeAt = 0;
  #interactiveYieldUntil = 0;
  #roundRobinCursor = 0;

  constructor(options: OutputSchedulerOptions) {
    this.#options = options;
    this.#maxChunkBytes = options.maxChunkBytes ?? MAX_TERMINAL_OUTPUT_CHUNK_BYTES;
    this.#maxBatchBytes = options.maxBatchBytes ?? DEFAULT_MAX_BATCH_BYTES;
    this.#batchWindowMs = options.batchWindowMs ?? DEFAULT_BATCH_WINDOW_MS;
    this.#burstIdleMs = options.burstIdleMs ?? DEFAULT_BURST_IDLE_MS;
    this.#mountQueueLimitBytes = options.mountQueueLimitBytes ?? DEFAULT_MOUNT_QUEUE_LIMIT_BYTES;
  }

  registerMount(mountId: number, terminalKey: string = String(mountId)): void {
    this.#knownMounts.set(mountId, terminalKey);
  }

  /**
   * On input / image (`yieldBulk = true`): claim interactive focus unconditionally and yield competing bulk streams.
   * On passive visible `take` (`yieldBulk = false`): seed focus only when no active mount holds focus so a sibling
   * pane's layout/resize `take` cannot steal focus away from the terminal the user is typing in.
   */
  markInteractive(mountId: number, yieldBulk: boolean = true): void {
    if (yieldBulk || this.#focusedMountId === undefined) {
      this.#focusedMountId = mountId;
    }
    if (yieldBulk) this.#interactiveYieldUntil = Date.now() + INTERACTIVE_YIELD_MS;
    const queue = this.#queues.get(mountId);
    if (!queue) return;
    queue.interactivePending = true;
    if (queue.bytes > 0) this.#pump(false);
  }

  /** The client's pane for this mount was hidden or shown; showing it sends held output at once. */
  setHidden(mountId: number, hidden: boolean): void {
    if (hidden) {
      this.#hidden.add(mountId);
      return;
    }
    this.#unheldUntil.delete(mountId);
    if (!this.#hidden.delete(mountId)) return;
    this.flushMount(mountId);
  }

  /** The stream (re)started or the PTY changed size: the following snapshot or redraw is not held (see HIDDEN_SETTLE_MS). */
  settle(mountId: number): void {
    if (this.#hidden.has(mountId)) this.#unheldUntil.set(mountId, Date.now() + HIDDEN_SETTLE_MS);
  }

  clearFocus(mountId: number): void {
    if (this.#focusedMountId === mountId) this.#focusedMountId = undefined;
  }

  /** Sync transport pending byte count after a control record is sent. */
  notePending(pending: number): void {
    this.#pendingBytes = pending;
    this.#pendingSeq += 1;
  }

  /** Enqueue terminal output bytes; returns a Promise for backpressure above the queue limit, strictly ordered per mount. */
  push(
    mountId: number,
    data: Uint8Array,
    signal: AbortSignal,
    options?: { immediate?: boolean },
  ): Promise<void> | undefined {
    if (this.#disposed || signal.aborted || data.byteLength === 0) return undefined;
    const queue = this.#queueOf(mountId);
    if (queue.bytes === 0) queue.queuedAt = Date.now();
    queue.chunks.push(data);
    queue.bytes += data.byteLength;
    if (options?.immediate) queue.immediate = true;
    this.#pump(false);
    if (this.#disposed || signal.aborted || queue.bytes < this.#mountQueueLimitBytes)
      return undefined;
    return waitQueueSpace(queue, signal);
  }

  /** Flush all buffered output for this mount in order immediately before sending `size` or natural `unmounted`. */
  flushMount(mountId: number): void {
    if (this.#disposed) return;
    const queue = this.#queues.get(mountId);
    if (!queue || queue.bytes === 0) return;
    const now = Date.now();
    while (!this.#disposed && queue.bytes > 0) this.#sendFromQueue(queue, now, this.#maxBatchBytes);
    queue.interactivePending = false;
    queue.immediate = false;
    this.#clearTimerIfEmpty();
  }

  /** Client explicitly unmounted: discard unsent buffered output for this mount and clear focus. */
  dropMount(mountId: number): void {
    this.#knownMounts.delete(mountId);
    this.#hidden.delete(mountId);
    this.#unheldUntil.delete(mountId);
    this.clearFocus(mountId);
    const queue = this.#queues.get(mountId);
    if (!queue) return;
    clearMountQueue(queue, this.#mountQueueLimitBytes);
    this.#queues.delete(mountId);
    this.#clearTimerIfEmpty();
  }

  /** Channel closed or disconnected: cancel the micro-batch timer, clear all buffers, and wake waiters. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#clearTimer();
    for (const queue of this.#queues.values()) clearMountQueue(queue, this.#mountQueueLimitBytes);
    this.#queues.clear();
    this.#knownMounts.clear();
    this.#hidden.clear();
    this.#unheldUntil.clear();
    this.#focusedMountId = undefined;
  }

  #queueOf(mountId: number): MountQueue {
    const existing = this.#queues.get(mountId);
    if (existing) return existing;
    const created = createMountQueue(mountId, mountId === this.#focusedMountId);
    this.#queues.set(mountId, created);
    return created;
  }

  #clearTimerIfEmpty(): void {
    for (const queue of this.#queues.values()) if (queue.bytes > 0) return;
    this.#clearTimer();
  }

  #clearTimer(): void {
    if (this.#batchTimer === undefined) return;
    clearTimeout(this.#batchTimer);
    this.#batchTimer = undefined;
    this.#batchTimerAt = Number.POSITIVE_INFINITY;
  }

  #armTimer(delayMs: number): void {
    if (this.#disposed) return;
    const wait = Math.max(1, Math.ceil(delayMs));
    const targetAt = Date.now() + wait;
    if (this.#batchTimer !== undefined && this.#batchTimerAt <= targetAt) return;
    this.#clearTimer();
    this.#batchTimerAt = targetAt;
    this.#batchTimer = setTimeout(() => {
      this.#batchTimer = undefined;
      this.#batchTimerAt = Number.POSITIVE_INFINITY;
      if (!this.#disposed) this.#pump(true);
    }, wait);
  }

  #waitDrain(): void {
    if (this.#draining || this.#disposed) return;
    this.#draining = true;
    const startSeq = this.#pendingSeq;
    void this.#options.drained().then(() => {
      this.#draining = false;
      // Clear pending bytes only if no new `send` or `notePending` occurred while waiting; otherwise keep the latest watermark.
      if (this.#pendingSeq === startSeq) this.#pendingBytes = 0;
      if (!this.#disposed) this.#pump(true);
    });
  }

  #isReady(queue: MountQueue, now: number, timerFired: boolean, isPriority: boolean): boolean {
    if (queue.bytes === 0) return false;
    if (timerFired || queue.immediate || queue.bytes >= this.#maxChunkBytes) return true;
    if (isPriority && queue.bytes <= INTERACTIVE_BYTES && queue.interactivePending) return true;
    return now - queue.lastFlushAt >= this.#burstIdleMs;
  }

  #waterLimitFor(queue: MountQueue): number {
    // Relay-budgeted `immediate` items, exclusive single mounts, and the currently focused terminal may use the full high-water limit.
    if (queue.immediate || this.#isFocusedTerminal(queue.mountId) || this.#knownMounts.size <= 1)
      return this.#options.highWaterBytes;
    return this.#options.bulkHighWaterBytes;
  }

  #isFocusedTerminal(mountId: number): boolean {
    if (this.#focusedMountId === undefined) return false;
    if (mountId === this.#focusedMountId) return true;
    const focusedKey = this.#knownMounts.get(this.#focusedMountId);
    return focusedKey !== undefined && focusedKey === this.#knownMounts.get(mountId);
  }

  /** Milliseconds a hidden mount's queue still coalesces, or undefined when it may be sent now. */
  #holdFor(queue: MountQueue, now: number): number | undefined {
    if (!this.#hidden.has(queue.mountId) || queue.immediate || queue.interactivePending)
      return undefined;
    if (queue.bytes >= this.#maxChunkBytes) return undefined;
    const unheldUntil = this.#unheldUntil.get(queue.mountId);
    if (unheldUntil !== undefined) {
      if (now < unheldUntil) return undefined;
      this.#unheldUntil.delete(queue.mountId);
    }
    const left = queue.queuedAt + HIDDEN_FLUSH_MS - now;
    return left > 0 ? left : undefined;
  }

  #partitionQueues(now: number): {
    priority: MountQueue[];
    normal: MountQueue[];
    heldMs: number | undefined;
  } {
    const nonEmpty: MountQueue[] = [];
    let hasBulkBacklog = false;
    let heldMs: number | undefined;
    for (const queue of this.#queues.values()) {
      if (queue.bytes === 0) continue;
      const hold = this.#holdFor(queue, now);
      if (hold !== undefined) {
        heldMs = minDelay(heldMs, hold);
        continue;
      }
      nonEmpty.push(queue);
      if (queue.bytes >= this.#maxChunkBytes && queue.mountId !== this.#focusedMountId)
        hasBulkBacklog = true;
    }
    const priority: MountQueue[] = [];
    const normal: MountQueue[] = [];
    for (const queue of nonEmpty) {
      const isPriority =
        queue.mountId === this.#focusedMountId ||
        queue.interactivePending ||
        (hasBulkBacklog &&
          queue.bytes <= INTERACTIVE_BYTES &&
          now - queue.lastFlushAt >= this.#burstIdleMs);
      (isPriority ? priority : normal).push(queue);
    }
    return { priority, normal, heldMs };
  }

  /** Dequeue focused and small-packet mounts first; small packets bypass bulk watermarks and micro-batch independently of bulk backpressure. */
  #pumpPriority(
    priority: readonly MountQueue[],
    now: number,
    timerFired: boolean,
  ): WaitState | undefined {
    let blockedByWater = false;
    let bypassDelayMs: number | undefined;
    let waterDelayMs: number | undefined;
    for (const queue of priority) {
      const canBypassWater = queue.bytes <= INTERACTIVE_BYTES;
      if (!this.#isReady(queue, now, timerFired, true)) {
        if (canBypassWater) bypassDelayMs = minDelay(bypassDelayMs, this.#batchWindowMs);
        else waterDelayMs = minDelay(waterDelayMs, this.#batchWindowMs);
        continue;
      }
      if (!canBypassWater && this.#pendingBytes >= this.#waterLimitFor(queue)) {
        blockedByWater = true;
        continue;
      }
      const bytesBefore = queue.bytes;
      this.#sendFromQueue(queue, now, canBypassWater ? queue.bytes : this.#maxBatchBytes);
      if (queue.mountId === this.#focusedMountId) {
        this.#interactiveYieldUntil = 0;
        if (bytesBefore >= this.#maxChunkBytes) this.#focusedLastBulkAt = now;
      }
      return undefined;
    }
    return { blockedByWater, bypassDelayMs, waterDelayMs };
  }

  #isCompeting(normal: readonly MountQueue[], now: number): boolean {
    return (
      this.#focusedMountId !== undefined &&
      this.#knownMounts.size > 1 &&
      now - this.#focusedLastBulkAt >= FOCUSED_BULK_WINDOW_MS &&
      normal.some((queue) => !this.#isFocusedTerminal(queue.mountId))
    );
  }

  /** Round-robin chunks from normal/bulk mounts; Relay-budgeted `immediate` items are exempt from competing pacing and tight watermarks. */
  #pumpNormal(
    normal: readonly MountQueue[],
    now: number,
    timerFired: boolean,
  ): WaitState | undefined {
    const competing = this.#isCompeting(normal, now);
    const holdUntil = competing ? Math.max(this.#bulkResumeAt, this.#interactiveYieldUntil) : 0;
    const start = this.#roundRobinCursor % normal.length;
    const records: DownstreamRecord[] = [];
    const touched: MountQueue[] = [];
    let batchBytes = 0;
    let blockedByWater = false;
    let waterDelayMs: number | undefined;
    let sentCompeting = false;

    for (let step = 0; step < normal.length && batchBytes < this.#maxBatchBytes; step += 1) {
      const queue = normal[(start + step) % normal.length];
      if (!queue) continue;
      const queueCompeting = competing && !queue.immediate;
      if (queueCompeting && holdUntil > now) {
        waterDelayMs = minDelay(waterDelayMs, holdUntil - now);
        continue;
      }
      if (!this.#isReady(queue, now, timerFired, false)) {
        waterDelayMs = minDelay(waterDelayMs, this.#batchWindowMs);
        continue;
      }
      if (this.#pendingBytes + batchBytes >= this.#waterLimitFor(queue)) {
        blockedByWater = true;
        continue;
      }
      const cap = queueCompeting
        ? Math.min(this.#maxBatchBytes, this.#options.bulkHighWaterBytes)
        : this.#maxBatchBytes;
      if (batchBytes >= cap) continue;
      const limit = queueCompeting
        ? Math.min(this.#maxChunkBytes, cap - batchBytes)
        : cap - batchBytes;
      const taken = takeRecords(queue, records, limit, this.#maxChunkBytes, queueCompeting);
      if (taken === 0) continue;
      batchBytes += taken;
      touched.push(queue);
      if (queueCompeting) sentCompeting = true;
    }

    if (records.length === 0) return { blockedByWater, bypassDelayMs: undefined, waterDelayMs };
    this.#roundRobinCursor = (start + 1) % normal.length;
    this.#transmit(records, true);
    if (sentCompeting) this.#bulkResumeAt = now + BULK_COMPETING_PACE_MS;
    for (const queue of touched) {
      queue.lastFlushAt = now;
      if (queue.bytes === 0) queue.immediate = false;
      releaseWaiters(queue, this.#disposed, this.#mountQueueLimitBytes);
    }
    return undefined;
  }

  #pump(timerFired: boolean): void {
    if (this.#disposed) return;
    let blockedByWater = false;
    let bypassDelayMs: number | undefined;
    let waterDelayMs: number | undefined;
    let heldMs: number | undefined;

    while (!this.#disposed) {
      const now = Date.now();
      const partition = this.#partitionQueues(now);
      const { priority, normal } = partition;
      heldMs = partition.heldMs;
      if (priority.length === 0 && normal.length === 0) {
        this.#clearTimer();
        if (heldMs !== undefined) this.#armTimer(heldMs);
        return;
      }
      const prioWait = this.#pumpPriority(priority, now, timerFired);
      if (!prioWait) continue;
      ({ blockedByWater, bypassDelayMs, waterDelayMs } = prioWait);
      if (normal.length > 0) {
        const normalWait = this.#pumpNormal(normal, now, timerFired);
        if (!normalWait) continue;
        blockedByWater ||= normalWait.blockedByWater;
        waterDelayMs = minDelay(waterDelayMs, normalWait.waterDelayMs);
      }
      break;
    }

    if (this.#disposed) return;
    if (blockedByWater) this.#waitDrain();
    // Even when normal bulk is blocked by watermarks, keep the timer armed if a focused small packet is in the micro-batch window so `drained()` cannot starve it.
    const timerDelay = minDelay(
      blockedByWater ? bypassDelayMs : minDelay(bypassDelayMs, waterDelayMs),
      heldMs,
    );
    if (timerDelay !== undefined) this.#armTimer(timerDelay);
    else this.#clearTimerIfEmpty();
  }

  #sendFromQueue(queue: MountQueue, now: number, maxBytes: number): void {
    const records: DownstreamRecord[] = [];
    takeRecords(queue, records, Math.max(1, maxBytes), this.#maxChunkBytes, false);
    if (records.length === 0) return;
    this.#transmit(
      records,
      this.#hidden.has(queue.mountId) ||
        !(this.#isFocusedTerminal(queue.mountId) || queue.interactivePending),
    );
    queue.lastFlushAt = now;
    if (queue.bytes === 0) {
      queue.interactivePending = false;
      queue.immediate = false;
    }
    releaseWaiters(queue, this.#disposed, this.#mountQueueLimitBytes);
  }

  #transmit(records: readonly DownstreamRecord[], background: boolean): void {
    const [first] = records;
    if (!first) return;
    const encoded =
      records.length === 1 ? encodeTerminalRecord(first) : encodeTerminalRecords(records);
    this.#pendingBytes = this.#options.send(encoded, background);
    this.#pendingSeq += 1;
  }
}
