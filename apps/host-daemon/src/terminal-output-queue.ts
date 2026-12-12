import type { DownstreamRecord } from "@sigo/terminals/contract";

export interface Waiter {
  readonly resolve: () => void;
  readonly cleanup: () => void;
}

export interface MountQueue {
  readonly mountId: number;
  readonly chunks: Uint8Array[];
  offset: number;
  bytes: number;
  /** Timestamp of the last output flush for this mount (ms, using Date.now for fake timer compatibility). */
  lastFlushAt: number;
  /** Recent user interaction (input / image / visible take): forces 0 ms direct flush on the next small output chunk. */
  interactivePending: boolean;
  /** Explicitly requires immediate delivery (e.g., Relay budget rate-limiting mode). */
  immediate: boolean;
  /** When the oldest queued byte arrived (ms, Date.now); hidden mounts coalesce from here (SIGO-524 follow-up C1). */
  queuedAt: number;
  readonly waiters: Waiter[];
}

export function createMountQueue(mountId: number, interactivePending: boolean): MountQueue {
  return {
    mountId,
    chunks: [],
    offset: 0,
    bytes: 0,
    lastFlushAt: Number.NEGATIVE_INFINITY,
    interactivePending,
    immediate: false,
    queuedAt: 0,
    waiters: [],
  };
}

/** Return the smaller of two optional wait durations. */
export function minDelay(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.min(a, b);
}

/** Wait until queued bytes for this mount drop below the limit (or the abort signal fires). */
export function waitQueueSpace(queue: MountQueue, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = () => {
      const index = queue.waiters.indexOf(waiter);
      if (index >= 0) queue.waiters.splice(index, 1);
      waiter.cleanup();
      resolve();
    };
    const waiter: Waiter = {
      resolve: done,
      cleanup: () => signal.removeEventListener("abort", done),
    };
    signal.addEventListener("abort", done, { once: true });
    queue.waiters.push(waiter);
  });
}

/** Wake all waiters when queue space frees up or during forced cleanup. */
export function releaseWaiters(queue: MountQueue, force: boolean, limitBytes: number): void {
  if (queue.waiters.length === 0) return;
  if (!force && queue.bytes >= limitBytes) return;
  for (const waiter of queue.waiters.splice(0)) {
    waiter.cleanup();
    waiter.resolve();
  }
}

/** Drop all unsent bytes in the queue and wake all waiters. */
export function clearMountQueue(queue: MountQueue, limitBytes: number): void {
  queue.chunks.length = 0;
  queue.offset = 0;
  queue.bytes = 0;
  releaseWaiters(queue, true, limitBytes);
}

/** Take up to `limit` bytes from the mount queue and append to `records`, returning bytes actually taken. */
export function takeRecords(
  queue: MountQueue,
  records: DownstreamRecord[],
  limit: number,
  maxChunkBytes: number,
  singleChunk: boolean,
): number {
  let taken = 0;
  while (queue.bytes > 0 && taken < limit) {
    const size = Math.min(maxChunkBytes, limit - taken);
    if (size <= 0) break;
    const chunk = takeChunk(queue, size);
    records.push({ kind: "output", mountId: queue.mountId, data: chunk });
    taken += chunk.byteLength;
    if (singleChunk) break;
  }
  return taken;
}

/** Take up to `maxBytes` from the head of the mount queue; zero-copy slice when one chunk suffices, otherwise merges chunks. */
export function takeChunk(queue: MountQueue, maxBytes: number): Uint8Array {
  const first = queue.chunks[0];
  if (!first) return new Uint8Array(0);
  const firstAvailable = first.byteLength - queue.offset;
  if (firstAvailable >= maxBytes) return sliceHead(queue, first, maxBytes);
  if (queue.chunks.length === 1) return sliceHead(queue, first, firstAvailable);
  return mergeChunks(queue, Math.min(queue.bytes, maxBytes));
}

function sliceHead(queue: MountQueue, head: Uint8Array, length: number): Uint8Array {
  const slice =
    queue.offset === 0 && length === head.byteLength
      ? head
      : head.subarray(queue.offset, queue.offset + length);
  queue.offset += length;
  queue.bytes -= length;
  if (queue.offset >= head.byteLength) {
    queue.chunks.shift();
    queue.offset = 0;
  }
  return slice;
}

function mergeChunks(queue: MountQueue, total: number): Uint8Array {
  const merged = new Uint8Array(total);
  let written = 0;
  while (written < total) {
    const head = queue.chunks[0];
    if (!head) break;
    const available = head.byteLength - queue.offset;
    const need = total - written;
    if (available <= need) {
      merged.set(queue.offset === 0 ? head : head.subarray(queue.offset), written);
      written += available;
      queue.chunks.shift();
      queue.offset = 0;
    } else {
      merged.set(head.subarray(queue.offset, queue.offset + need), written);
      written += need;
      queue.offset += need;
    }
  }
  queue.bytes -= written;
  return merged;
}
