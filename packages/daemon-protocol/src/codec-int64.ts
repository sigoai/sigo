const TWO_POW_32 = 4_294_967_296;
const MAX_SAFE_UINT64_HI = 0x1fffff;

function assertSafeInteger(value: number, unsigned: boolean): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`64-bit JS_NUMBER field must be a safe integer (got ${String(value)}).`);
  }
  if (unsigned && value < 0) {
    throw new RangeError(
      `Unsigned 64-bit JS_NUMBER field cannot be negative (got ${String(value)}).`,
    );
  }
}

export function splitSafeInt64(value: number, unsigned: boolean): { lo: number; hi: number } {
  assertSafeInteger(value, unsigned);
  const hi = Math.floor(value / TWO_POW_32) | 0;
  const lo = (value - hi * TWO_POW_32) >>> 0;
  return { lo, hi };
}

export function joinSignedInt64(lo: number, hi: number): number {
  const value = hi * TWO_POW_32 + (lo >>> 0);
  if (!Number.isSafeInteger(value)) {
    throw new RangeError("Decoded signed 64-bit JS_NUMBER field exceeds JS safe integer range.");
  }
  return value;
}

export function joinUnsignedInt64(lo: number, hi: number): number {
  const unsignedHi = hi >>> 0;
  if (unsignedHi > MAX_SAFE_UINT64_HI) {
    throw new RangeError("Decoded unsigned 64-bit JS_NUMBER field exceeds JS safe integer range.");
  }
  return unsignedHi * TWO_POW_32 + (lo >>> 0);
}

/** Encode a 64-bit (lo, hi) pair into Protobuf varint bytes using only 32-bit JS numbers. */
export function encodeVarint64(lo: number, hi: number): Uint8Array {
  const out = new Uint8Array(10);
  let idx = 0;
  let uLo = lo >>> 0;
  let uHi = hi >>> 0;
  // Write 10-byte worst-case varint without BigInt.
  while (uHi !== 0 || uLo > 0x7f) {
    out[idx++] = (uLo & 0x7f) | 0x80;
    uLo = ((uLo >>> 7) | (uHi << 25)) >>> 0;
    uHi = uHi >>> 7;
  }
  out[idx++] = uLo & 0x7f;
  return out.subarray(0, idx);
}

/** Read a 64-bit varint from `buf` starting at `offset` into (lo, hi) 32-bit words. */
export function readVarint64(
  buf: Uint8Array,
  offset: number,
  end: number,
): { lo: number; hi: number; next: number } {
  let pos = offset;
  let lo = 0;
  let hi = 0;
  for (let shift = 0; shift < 28; shift += 7) {
    if (pos >= end) throw new RangeError("Truncated 64-bit varint.");
    const b = buf[pos++]!;
    lo |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { lo: lo >>> 0, hi: 0, next: pos };
  }
  if (pos >= end) throw new RangeError("Truncated 64-bit varint.");
  const mid = buf[pos++]!;
  lo |= (mid & 0x0f) << 28;
  hi = (mid & 0x70) >> 4;
  if ((mid & 0x80) === 0) return { lo: lo >>> 0, hi, next: pos };
  for (let shift = 3; shift <= 31; shift += 7) {
    if (pos >= end) throw new RangeError("Truncated 64-bit varint.");
    const b = buf[pos++]!;
    hi |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { lo: lo >>> 0, hi: hi | 0, next: pos };
  }
  throw new RangeError("Invalid 64-bit varint.");
}

export function encodeZigZag64(value: number): { lo: number; hi: number } {
  const { lo, hi } = splitSafeInt64(value, false);
  const sign = hi >> 31;
  const shiftedHi = ((hi << 1) | (lo >>> 31)) ^ sign;
  const shiftedLo = ((lo << 1) ^ sign) >>> 0;
  return { lo: shiftedLo, hi: shiftedHi };
}

export function decodeZigZag64(lo: number, hi: number): number {
  const mask = -(lo & 1);
  const decodedLo = (((lo >>> 1) | (hi << 31)) ^ mask) >>> 0;
  const decodedHi = ((hi >>> 1) ^ mask) | 0;
  return joinSignedInt64(decodedLo, decodedHi);
}

export function encodeFixed64(value: number, unsigned: boolean): Uint8Array {
  const { lo, hi } = splitSafeInt64(value, unsigned);
  const bytes = new Uint8Array(8);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, lo, true);
  view.setInt32(4, hi, true);
  return bytes;
}

export function decodeFixed64(buf: Uint8Array, offset: number, unsigned: boolean): number {
  if (offset + 8 > buf.byteLength) throw new RangeError("Truncated fixed64 field.");
  const view = new DataView(buf.buffer, buf.byteOffset + offset, 8);
  const lo = view.getUint32(0, true);
  const hi = view.getInt32(4, true);
  return unsigned ? joinUnsignedInt64(lo, hi) : joinSignedInt64(lo, hi);
}
