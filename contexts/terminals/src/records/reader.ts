// Record decoding: whole-buffer decoding and incremental stream decoding (see format.ts for wire format). All failures throw `TerminalRecordError`.
import { controlHolderSchema, type ControlHolder } from "../control-holder.ts";
import { MAX_TERMINAL_UPLOAD_PATH_BYTES } from "../file-upload-contract.ts";
import { TERMINAL_IMAGE_CHUNK_BYTES, terminalImageTypes } from "../image-paste-contract.ts";
import { terminalReferenceSchema } from "../reference.ts";
import {
  checkBytes,
  checkCell,
  checkGrid,
  checkFileUpload,
  checkImage,
  MAX_RECORD_VIEWERS,
  MAX_STRING_BYTES,
  NULL_NAME,
  outOfRange,
  UPSTREAM_CODES,
} from "./fields.ts";
import {
  CHANNEL_END_REASONS,
  CONTROL_OWNERS,
  INPUT_REJECTIONS,
  FILE_UPLOAD_STATUSES,
  MAX_TERMINAL_INPUT_CHUNK_BYTES,
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
  MAX_TERMINAL_RECORD_BYTES,
  MAX_TERMINAL_REPLY_BYTES,
  PASTE_RESULTS,
  TAKE_RESULTS,
  TerminalRecordError,
  UNMOUNT_REASONS,
  type ControlRecord,
  type DownstreamRecord,
  type InputReceipt,
  type RecordDirection,
  type TerminalRecord,
  type UpstreamRecord,
} from "./format.ts";

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

class Reader {
  readonly #view: DataView;
  readonly #bytes: Uint8Array;
  #offset = 0;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  u8(): number {
    this.#need(1);
    return this.#view.getUint8(this.#offset++);
  }
  u16(): number {
    this.#need(2);
    const value = this.#view.getUint16(this.#offset, true);
    this.#offset += 2;
    return value;
  }
  u32(): number {
    this.#need(4);
    const value = this.#view.getUint32(this.#offset, true);
    this.#offset += 4;
    return value;
  }
  #f64(): number {
    this.#need(8);
    const value = this.#view.getFloat64(this.#offset, true);
    this.#offset += 8;
    return value;
  }
  time(): number {
    const value = this.#f64();
    if (!Number.isFinite(value) || value <= 0) outOfRange("write time");
    return value;
  }
  cursor(): { id: string; offset: number } {
    const id = this.str();
    const offset = this.#f64();
    if (!id || !Number.isSafeInteger(offset) || offset < 0) outOfRange("resume cursor");
    return { id, offset };
  }
  id(name: string, min = 1): number {
    const value = this.u32();
    if (value < min) outOfRange(name);
    return value;
  }
  grid(): { cols: number; rows: number } {
    const cols = this.u16();
    const rows = this.u16();
    checkGrid(cols, rows);
    return { cols, rows };
  }
  flag(name: string): boolean {
    const value = this.u8();
    if (value > 1) outOfRange(name);
    return value === 1;
  }
  code<T>(values: readonly T[], name: string, offset = 1): T {
    const value = values[this.u8() - offset];
    if (value === undefined) outOfRange(name);
    return value;
  }
  str(length = this.u16(), maxBytes = MAX_STRING_BYTES): string {
    if (length > maxBytes) outOfRange("string");
    const raw = this.#take(length);
    try {
      return utf8.decode(raw);
    } catch {
      return outOfRange("string encoding");
    }
  }
  holder(): ControlHolder {
    const kind = this.u8();
    if (kind === 1) return { kind: "computer" };
    if (kind !== 2) outOfRange("holder");
    const length = this.u16();
    const holder = controlHolderSchema.safeParse({
      kind: "device",
      name: length === NULL_NAME ? null : this.str(length),
    });
    if (!holder.success) outOfRange("holder name");
    return holder.data;
  }
  /** Remaining bytes, checked against the payload cap (copied out without referencing the caller's buffer). */
  rest(max: number, name: string): Uint8Array {
    const data = this.#take(this.#bytes.length - this.#offset).slice();
    checkBytes(data, max, name);
    return data;
  }
  end() {
    if (this.#offset !== this.#bytes.length) outOfRange("trailing bytes");
  }
  #take(length: number): Uint8Array {
    this.#need(length);
    const part = this.#bytes.subarray(this.#offset, this.#offset + length);
    this.#offset += length;
    return part;
  }
  #need(length: number) {
    if (this.#offset + length > this.#bytes.length)
      throw new TerminalRecordError("truncated", "field");
  }
}

function readUpstream(code: number, reader: Reader): UpstreamRecord {
  if (code === 0x09) return { kind: "budget", bytesPerSecond: reader.u32() };
  const mountId = reader.id("mountId");
  switch (code) {
    case 0x01:
    case 0x0e:
    case 0x10: {
      const flags = reader.u8();
      if (flags > 3) outOfRange("mount flags");
      const reference = terminalReferenceSchema.safeParse({
        environmentId: reader.str(),
        coreId: reader.str(),
        address: reader.str(),
      });
      if (!reference.success) outOfRange("reference");
      return {
        kind: "mount",
        mountId,
        visible: (flags & 1) === 1,
        reference: reference.data,
        ...((flags & 2) === 2 && { screenOnly: true }),
        ...(code === 0x0e && { resume: reader.flag("cursor") ? { cursor: reader.cursor() } : {} }),
        ...(code === 0x10 && { initialGrid: reader.grid() }),
      };
    }
    case 0x02:
      return { kind: "unmount", mountId };
    case 0x03:
      return { kind: "visibility", mountId, visible: reader.flag("visible") };
    case 0x04:
    case 0x0f: {
      const takeId = reader.id("takeId");
      return {
        kind: "take",
        mountId,
        takeId,
        ...reader.grid(),
        ...(code === 0x0f && { resume: true }),
      };
    }
    case 0x05: {
      const epoch = reader.id("epoch");
      return { kind: "resize", mountId, epoch, ...reader.grid() };
    }
    case 0x06:
    case 0x0c: {
      const epoch = reader.id("epoch");
      const seq = reader.id("seq");
      return {
        kind: "input",
        mountId,
        epoch,
        seq,
        data: reader.rest(MAX_TERMINAL_INPUT_CHUNK_BYTES, "input"),
        ...(code === 0x0c && { trace: true }),
      };
    }
    case 0x08:
      return { kind: "paste_cancel", mountId, pasteId: reader.id("pasteId") };
    case 0x0a: {
      const width = reader.u16();
      const height = reader.u16();
      checkCell(width, height);
      return { kind: "cell", mountId, width, height };
    }
    case 0x0d: {
      const pasteId = reader.id("pasteId");
      const epoch = reader.id("epoch");
      const total = reader.u32();
      const offset = reader.u32();
      const name = reader.str();
      const record = {
        kind: "file_upload",
        mountId,
        pasteId,
        epoch,
        total,
        offset,
        name,
        data:
          total === 0 ? new Uint8Array() : reader.rest(TERMINAL_IMAGE_CHUNK_BYTES, "upload chunk"),
      } as const;
      checkFileUpload(record);
      return record;
    }
    case 0x0b: {
      const epoch = reader.id("epoch");
      const seq = reader.id("seq");
      return {
        kind: "reply",
        mountId,
        epoch,
        seq,
        data: reader.rest(MAX_TERMINAL_REPLY_BYTES, "reply"),
      };
    }
    default: {
      const pasteId = reader.id("pasteId");
      const epoch = reader.id("epoch");
      const seq = reader.id("seq");
      const imageType = reader.code(terminalImageTypes, "image type");
      const flags = reader.u8();
      if (flags > 3) outOfRange("image flags");
      const record = {
        kind: "image",
        mountId,
        pasteId,
        epoch,
        seq,
        imageType,
        total: reader.id("image total"),
        offset: reader.u32(),
        last: (flags & 1) === 1,
        bracketed: (flags & 2) === 2,
        data: reader.rest(TERMINAL_IMAGE_CHUNK_BYTES, "image chunk"),
      } as const;
      checkImage(record);
      return record;
    }
  }
}

function readDownstream(code: number, reader: Reader): DownstreamRecord {
  if (code === 0x41) {
    const version = reader.u16();
    if (version < 1) outOfRange("version");
    return { kind: "hello", version, maxRecordBytes: reader.id("maxRecordBytes") };
  }
  if (code === 0x48) return { kind: "end", reason: reader.code(CHANNEL_END_REASONS, "end reason") };
  const mountId = reader.id("mountId");
  switch (code) {
    case 0x4c:
      return {
        kind: "resume_started",
        mountId,
        ...reader.cursor(),
        snapshot: reader.flag("snapshot"),
      };
    case 0x42:
      return { kind: "mounted", mountId };
    case 0x43:
      return { kind: "unmounted", mountId, reason: reader.code(UNMOUNT_REASONS, "unmount reason") };
    case 0x44:
      return {
        kind: "output",
        mountId,
        data: reader.rest(MAX_TERMINAL_OUTPUT_CHUNK_BYTES, "output"),
      };
    case 0x45:
      return { kind: "size", mountId, ...reader.grid() };
    case 0x46:
      return readControl(mountId, reader);
    case 0x4b: {
      const pasteId = reader.id("pasteId");
      const result = reader.code(FILE_UPLOAD_STATUSES, "file upload result");
      const base = { kind: "file_uploaded", mountId, pasteId } as const;
      if (result === "done")
        return { ...base, result, path: reader.str(undefined, MAX_TERMINAL_UPLOAD_PATH_BYTES) };
      if (result === "progress") return { ...base, result, received: reader.id("uploaded bytes") };
      return { ...base, result };
    }
    case 0x49:
    case 0x4a:
      return readInputReceipt(mountId, reader, code === 0x4a);
    default: {
      const pasteId = reader.id("pasteId");
      return {
        kind: "paste",
        mountId,
        pasteId,
        result: reader.code(PASTE_RESULTS, "paste result"),
      };
    }
  }
}

function readInputReceipt(mountId: number, reader: Reader, timed: boolean): InputReceipt {
  const seq = reader.id("seq");
  const result = reader.u8();
  const reason = reader.u8();
  if (result === 1 && reason === 0)
    return {
      kind: "input_receipt",
      mountId,
      seq,
      result: "accepted",
      ...(timed && { writtenAt: reader.time() }),
    };
  const rejection = INPUT_REJECTIONS[reason - 1];
  if (timed || result !== 2 || rejection === undefined) outOfRange("input receipt");
  return { kind: "input_receipt", mountId, seq, result: "rejected", reason: rejection };
}

function readControl(mountId: number, reader: Reader): ControlRecord {
  const epoch = reader.id("epoch");
  const takeId = reader.u32();
  const take = reader.code(TAKE_RESULTS, "take result", 0);
  if ((takeId === 0) !== (take === "none")) outOfRange("take result");
  const owner = reader.code(CONTROL_OWNERS, "owner", 0);
  const holder = owner === "other" ? reader.holder() : undefined;
  const count = reader.u8();
  if (count > MAX_RECORD_VIEWERS) outOfRange("viewers");
  const viewers = Array.from({ length: count }, () => reader.holder());
  const base = { kind: "control", mountId, epoch, takeId, take, viewers } as const;
  if (holder) return { ...base, owner: "other", holder };
  if (owner === "other") return outOfRange("holder");
  return { ...base, owner };
}

const DOWNSTREAM_CODES: ReadonlySet<number> = new Set([
  0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x4b, 0x4c,
]);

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

function hexCode(code: number) {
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
