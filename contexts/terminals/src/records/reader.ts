import { UPSTREAM_CODES } from "./fields.ts";
// Record decoding: whole-buffer decoding and incremental stream decoding (see format.ts for wire format). All failures throw `TerminalRecordError`.
import {
  MAX_TERMINAL_RECORD_BYTES,
  TerminalRecordError,
  type DownstreamRecord,
  type RecordDirection,
  type TerminalRecord,
  type UpstreamRecord,
} from "./format.ts";
import { Reader } from "./reader-bytes.ts";
import { DOWNSTREAM_CODES, readDownstream } from "./reader-downstream.ts";
import { readUpstream } from "./reader-upstream.ts";

export { Reader } from "./reader-bytes.ts";
export { readDownstream } from "./reader-downstream.ts";
export { readUpstream } from "./reader-upstream.ts";

/** Decode the body of a single upstream record (type + fields, without length prefix). */
export function decodeUpstreamRecord(body: Uint8Array): UpstreamRecord {
  const reader = new Reader(body);
  const code = reader.u8();
  if (!UPSTREAM_CODES.has(code)) throw new TerminalRecordError("unknown_type", hexCode(code));
  const record = readUpstream(code, reader);
  reader.end();
  return record;
}

/** Decode the body of a single downstream record (type + fields, without length prefix). */
export function decodeDownstreamRecord(body: Uint8Array): DownstreamRecord {
  const reader = new Reader(body);
  const code = reader.u8();
  if (!DOWNSTREAM_CODES.has(code)) throw new TerminalRecordError("unknown_type", hexCode(code));
  const record = readDownstream(code, reader);
  reader.end();
  return record;
}

function hexCode(code: number): string {
  return `0x${code.toString(16)}`;
}

function readLength(bytes: Uint8Array, offset: number): number {
  const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, true);
  if (length > MAX_TERMINAL_RECORD_BYTES) throw new TerminalRecordError("too_large", "record");
  if (length === 0) throw new TerminalRecordError("truncated", "empty record");
  return length;
}

/**
 * Decode a complete record batch (a WebSocket message or MessagePort delivery): must consist solely of whole records;
 * if any record fails, the whole batch fails without yielding earlier decoded records.
 */
export function decodeTerminalRecords(bytes: Uint8Array, direction: "up"): UpstreamRecord[];
export function decodeTerminalRecords(bytes: Uint8Array, direction: "down"): DownstreamRecord[];
export function decodeTerminalRecords(
  bytes: Uint8Array,
  direction: RecordDirection,
): TerminalRecord[] {
  const reader =
    direction === "up"
      ? new TerminalRecordReader<TerminalRecord>(decodeUpstreamRecord)
      : new TerminalRecordReader<TerminalRecord>(decodeDownstreamRecord);
  const records = reader.push(bytes);
  reader.finish();
  return records;
}

/**
 * Incremental decoding over a byte stream (relay, pipes): records may split at any boundary; leftover bytes at `finish()` mean truncation.
 * Refuses further input after a failure. `decode` is `decodeUpstreamRecord` or `decodeDownstreamRecord`.
 */
export class TerminalRecordReader<T extends TerminalRecord> {
  readonly #decode: (body: Uint8Array) => T;
  #pending: Uint8Array = new Uint8Array(0);
  #failed = false;

  constructor(decode: (body: Uint8Array) => T) {
    this.#decode = decode;
  }

  push(chunk: Uint8Array): T[] {
    if (this.#failed) throw new TerminalRecordError("out_of_range", "reader already failed");
    try {
      return this.#push(chunk);
    } catch (error) {
      this.#failed = true;
      throw error;
    }
  }

  finish(): void {
    if (this.#pending.length) {
      this.#failed = true;
      throw new TerminalRecordError("truncated", "stream ended inside a record");
    }
  }

  #push(chunk: Uint8Array): T[] {
    let bytes = chunk;
    if (this.#pending.length) {
      bytes = new Uint8Array(this.#pending.length + chunk.length);
      bytes.set(this.#pending);
      bytes.set(chunk, this.#pending.length);
    }
    const records: T[] = [];
    let offset = 0;
    while (bytes.length - offset >= 4) {
      const length = readLength(bytes, offset);
      if (bytes.length - offset - 4 < length) break;
      records.push(this.#decode(bytes.subarray(offset + 4, offset + 4 + length)));
      offset += 4 + length;
    }
    this.#pending = bytes.slice(offset);
    return records;
  }
}
