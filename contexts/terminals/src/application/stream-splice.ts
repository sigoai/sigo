// Content-aligned splicing of two `terminal.attach` channels of the same terminal (ADR-0049 decision 8).
//
// herdr-core DATA frames carry no stream offsets, but after a channel's attach snapshot every channel of a terminal carries
// byte-identical PTY output. Two channels are aligned by finding a window of one channel's recent bytes in the other's
// recent bytes; a unique match pins which byte of one channel is the same PTY byte as which byte of the other.

/** Recent bytes of one channel, addressed by absolute position in that channel's stream. */
export class ByteLog {
  readonly #capacity: number;
  #chunks: Uint8Array[] = [];
  #start: number;
  #end: number;

  constructor(origin: number, capacity: number) {
    this.#start = origin;
    this.#end = origin;
    this.#capacity = capacity;
  }

  /** Absolute position of the oldest retained byte. */
  get start(): number {
    return this.#start;
  }

  /** Absolute position just past the newest byte. */
  get end(): number {
    return this.#end;
  }

  append(data: Uint8Array): void {
    if (!data.byteLength) return;
    this.#chunks.push(data);
    this.#end += data.byteLength;
    while (this.#end - this.#start > this.#capacity) {
      const first = this.#chunks[0];
      if (!first) break;
      const excess = this.#end - this.#start - this.#capacity;
      if (first.byteLength <= excess) {
        this.#chunks.shift();
        this.#start += first.byteLength;
      } else {
        this.#chunks[0] = first.subarray(excess);
        this.#start += excess;
      }
    }
  }

  /** Copy of the retained bytes in `[from, to)`; both must lie within `[start, end]`. */
  bytes(from: number = this.#start, to: number = this.#end): Uint8Array {
    const out = new Uint8Array(Math.max(0, to - from));
    let position = this.#start;
    let written = 0;
    for (const chunk of this.#chunks) {
      const chunkEnd = position + chunk.byteLength;
      if (chunkEnd > from && position < to) {
        const begin = Math.max(from, position) - position;
        const stop = Math.min(to, chunkEnd) - position;
        out.set(chunk.subarray(begin, stop), written);
        written += stop - begin;
      }
      position = chunkEnd;
      if (position >= to) break;
    }
    return out;
  }
}

/** `older` position `olderAt` and `newer` position `newerAt` are the same PTY byte boundary. */
export interface Alignment {
  olderAt: number;
  newerAt: number;
}

/** Window sizes tried, largest first; smaller windows let slow output align sooner. */
const WINDOWS = [4096, 1024, 256] as const;

/**
 * Align two channels by content. Tries the newest bytes of each channel in the other's log (whichever channel is behind
 * still has to receive the other's newest bytes, so only the one that is ahead can match). Returns `"ambiguous"` when
 * the output is periodic enough that a window matches more than once, and `undefined` when nothing matches yet.
 */
export function align(older: ByteLog, newer: ByteLog): Alignment | "ambiguous" | undefined {
  const olderBytes = older.bytes();
  const newerBytes = newer.bytes();
  let ambiguous = false;
  for (const window of WINDOWS) {
    if (newerBytes.byteLength >= window) {
      const found = findUnique(olderBytes, newerBytes.subarray(newerBytes.byteLength - window));
      if (found === "ambiguous") ambiguous = true;
      else if (found !== undefined)
        return { olderAt: older.start + found + window, newerAt: newer.end };
    }
    if (olderBytes.byteLength >= window) {
      const found = findUnique(newerBytes, olderBytes.subarray(olderBytes.byteLength - window));
      if (found === "ambiguous") ambiguous = true;
      else if (found !== undefined)
        return { olderAt: older.end, newerAt: newer.start + found + window };
    }
  }
  return ambiguous ? "ambiguous" : undefined;
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let index = 0; index < a.byteLength; index += 1) if (a[index] !== b[index]) return false;
  return true;
}

const HASH_BASE = 0x01000193;

/** Index of the only occurrence of `needle` in `haystack` (Rabin-Karp), `"ambiguous"` for several. */
function findUnique(haystack: Uint8Array, needle: Uint8Array): number | "ambiguous" | undefined {
  const width = needle.byteLength;
  if (!width || haystack.byteLength < width) return undefined;
  let target = 0;
  let rolling = 0;
  let power = 1;
  for (let index = 0; index < width; index += 1) {
    target = (Math.imul(target, HASH_BASE) + (needle[index] ?? 0)) | 0;
    rolling = (Math.imul(rolling, HASH_BASE) + (haystack[index] ?? 0)) | 0;
    if (index > 0) power = Math.imul(power, HASH_BASE);
  }
  let found: number | undefined;
  for (let start = 0; ; start += 1) {
    if (rolling === target && matchesAt(haystack, needle, start)) {
      if (found !== undefined) return "ambiguous";
      found = start;
    }
    const next = start + width;
    if (next >= haystack.byteLength) break;
    rolling =
      (Math.imul(rolling - Math.imul(haystack[start] ?? 0, power), HASH_BASE) +
        (haystack[next] ?? 0)) |
      0;
  }
  return found;
}

function matchesAt(haystack: Uint8Array, needle: Uint8Array, start: number) {
  for (let index = 0; index < needle.byteLength; index += 1)
    if (haystack[start + index] !== needle[index]) return false;
  return true;
}
