import { z } from "zod";

// RFC 9562 UUIDv7 Document IDs, 48-bit random shortIds (last 12 hex digits), and
// jittered fractional-index sort keys for sibling ordering (ADR-0069).

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE62_LEN = BASE62.length;
const FIRST_CHAR = BASE62[0]!;
const LAST_CHAR = BASE62[BASE62_LEN - 1]!;
const MID_CHAR = BASE62[Math.floor(BASE62_LEN / 2)]!;

export const documentIdSchema: z.ZodType<string> = z.uuid();
export const documentShortIdSchema: z.ZodType<string> = z.string().regex(/^[0-9a-f]{12}$/);
export const documentSortKeySchema: z.ZodType<string> = z.string().min(1).max(256);

function byteHex(byte: number): string {
  return byte.toString(16).padStart(2, "0");
}

/**
 * Generates an RFC 9562 UUIDv7 using `crypto.getRandomValues`.
 * The first 48 bits carry the Unix millisecond timestamp; the trailing 48 bits (`rand_b`)
 * are cryptographically random so multiple Documents created in the same millisecond get unique `shortId`s.
 */
export function createDocumentId(now: number = Date.now()): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const ts = BigInt(Math.max(0, Math.trunc(now)));
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);
  // Version 7 (0111xxxx) and RFC 4122/9562 variant (10xxxxxx).
  bytes[6] = 0x70 | (bytes[6]! & 0x0f);
  bytes[8] = 0x80 | (bytes[8]! & 0x3f);

  const hex = Array.from(bytes, byteHex).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Derives a Document's canonical 12-hex-character `shortId` from the trailing 48 random bits
 * of its UUIDv7 `id` (ADR-0069).
 */
export function documentShortIdFromId(id: string): string {
  const compact = id.replaceAll("-", "").toLowerCase();
  if (compact.length !== 32 || !/^[0-9a-f]{32}$/.test(compact)) {
    throw new Error(`Invalid Document UUID: ${id}`);
  }
  return compact.slice(-12);
}

function randomBase62(length: number): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += BASE62[bytes[i]! % BASE62_LEN]!;
  }
  return out;
}

function charIndex(value: string, pos: number, fallback: number): number {
  if (pos >= value.length) return fallback;
  const idx = BASE62.indexOf(value[pos]!);
  return idx >= 0 ? idx : fallback;
}

function midpointBetween(before: string, after: string): string {
  let pos = 0;
  let prefix = "";
  for (;;) {
    const lo = charIndex(before, pos, 0);
    const hi = charIndex(after, pos, BASE62_LEN);
    if (lo === hi) {
      prefix += BASE62[lo]!;
      pos += 1;
      continue;
    }
    if (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      return prefix + BASE62[mid]!;
    }
    // Adjacent digits: keep `lo` and find a digit strictly greater than `before[pos + 1]`.
    prefix += BASE62[lo]!;
    pos += 1;
    for (;;) {
      const nextLo = charIndex(before, pos, 0);
      if (nextLo < BASE62_LEN - 1) {
        const mid = Math.floor((nextLo + BASE62_LEN) / 2);
        return prefix + BASE62[mid]!;
      }
      prefix += LAST_CHAR;
      pos += 1;
    }
  }
}

/**
 * Generates a jittered lexicographical fractional-index string strictly between `before` and `after`
 * (using standard UTF-16 code-unit order, matching SQLite `BINARY` collation).
 */
export function generateSortKeyBetween(
  before: string | null | undefined,
  after: string | null | undefined,
): string {
  const lo = before ?? "";
  const hi = after ?? "";
  if (lo && hi && !(lo < hi)) {
    throw new Error(`Sort key bounds must satisfy before < after (${lo} vs ${hi}).`);
  }

  let base: string;
  if (!lo && !hi) {
    base = `a${MID_CHAR}`;
  } else if (!lo) {
    // Strictly before `hi`.
    base = midpointBetween(FIRST_CHAR, hi);
    if (!(base < hi)) {
      base = `${FIRST_CHAR}${base}`;
    }
  } else if (!hi) {
    // Strictly after `lo`: step the leading character up when room remains, otherwise extend.
    const head = charIndex(lo, 0, 0);
    if (head < BASE62_LEN - 2) {
      base = BASE62[head + 1]!;
    } else {
      base = `${lo}${MID_CHAR}`;
    }
  } else {
    base = midpointBetween(lo, hi);
  }

  // Append 2 base-62 jitter characters so concurrent sibling inserts rarely collide.
  const jittered = `${base}${randomBase62(2)}`;
  if ((!lo || lo < jittered) && (!hi || jittered < hi)) {
    return jittered;
  }
  return base;
}

/** Generates a jittered sort key ordered after `last` (or an initial key when the list is empty). */
export function generateTrailingSortKey(last: string | null | undefined): string {
  return generateSortKeyBetween(last ?? null, null);
}
