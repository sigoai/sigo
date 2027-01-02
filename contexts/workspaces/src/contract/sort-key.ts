const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE62_LEN = BASE62.length;
const FIRST_CHAR = BASE62[0]!;
const LAST_CHAR = BASE62[BASE62_LEN - 1]!;
const MID_CHAR = BASE62[Math.floor(BASE62_LEN / 2)]!;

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

/** Removing zero padding preserves the interval and makes every key densely insertable. */
export function generateManualOrderKey(before?: string | null, after?: string | null): string {
  return generateSortKeyBetween(before, after).replace(/0+$/, "");
}

/** Spread keys across the available range to keep their lengths bounded. */
export function allocateManualOrderKeys(count: number): string[] {
  const keys: string[] = [];
  function fill(start: number, end: number, before?: string, after?: string) {
    if (start >= end) return;
    const middle = Math.floor((start + end) / 2);
    const key = generateManualOrderKey(before, after);
    keys[middle] = key;
    fill(start, middle, before, key);
    fill(middle + 1, end, key, after);
  }
  fill(0, count);
  return keys;
}
