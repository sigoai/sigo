import type { ControlHolder } from "../control-holder.ts";
// Record encoding: serialize `TerminalRecord` into length-prefixed bytes (see format.ts for wire format).
import { MAX_TERMINAL_UPLOAD_PATH_BYTES } from "../file-upload-contract.ts";
import { terminalImageTypes } from "../image-paste-contract.ts";
import { terminalReferenceSchema } from "../reference.ts";
import {
  checkBytes,
  checkCell,
  checkColors,
  checkGrid,
  checkFileUpload,
  checkId,
  codeOf,
  MAX_RECORD_VIEWERS,
  MAX_STRING_BYTES,
  NULL_NAME,
  checkImage,
  outOfRange,
  TYPE_CODES,
} from "./fields.ts";
import {
  CHANNEL_END_REASONS,
  clientInstancePattern,
  CONTROL_OWNERS,
  INPUT_REJECTIONS,
  FILE_UPLOAD_STATUSES,
  MAX_TERMINAL_INPUT_CHUNK_BYTES,
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
  MAX_TERMINAL_RECORD_BYTES,
  MAX_TERMINAL_REPLY_BYTES,
  PASTE_RESULTS,
  statesControlGrid,
  TAKE_RESULTS,
  TerminalRecordError,
  UNMOUNT_REASONS,
  type ControlRecord,
  type TerminalRecord,
} from "./format.ts";

class Writer {
  readonly #parts: Uint8Array[] = [];
  #length = 0;

  u8(value: number) {
    this.#push(Uint8Array.of(value));
  }
  u16(value: number) {
    this.#push(Uint8Array.of(value & 0xff, value >>> 8));
  }
  u32(value: number) {
    const part = new Uint8Array(4);
    new DataView(part.buffer).setUint32(0, value, true);
    this.#push(part);
  }
  time(value: number) {
    if (!Number.isFinite(value) || value <= 0) outOfRange("write time");
    this.#f64(value);
  }
  cursor(id: string, offset: number) {
    if (!id || !Number.isSafeInteger(offset) || offset < 0) outOfRange("resume cursor");
    this.str(id);
    this.#f64(offset);
  }
  #f64(value: number) {
    const part = new Uint8Array(8);
    new DataView(part.buffer).setFloat64(0, value, true);
    this.#push(part);
  }
  str(value: string, maxBytes = MAX_STRING_BYTES) {
    const encoded = new TextEncoder().encode(value);
    if (encoded.length > maxBytes) outOfRange("string");
    this.u16(encoded.length);
    this.#push(encoded);
  }
  bytes(value: Uint8Array) {
    this.#push(value);
  }
  holder(holder: ControlHolder) {
    if (holder.kind === "computer") return this.u8(1);
    this.u8(2);
    if (holder.name === null) return this.u16(NULL_NAME);
    if (holder.name.length > 256) outOfRange("holder name");
    this.str(holder.name);
  }
  finish(): Uint8Array<ArrayBuffer> {
    if (this.#length > MAX_TERMINAL_RECORD_BYTES)
      throw new TerminalRecordError("too_large", "record");
    const record = new Uint8Array(4 + this.#length);
    new DataView(record.buffer).setUint32(0, this.#length, true);
    let offset = 4;
    for (const part of this.#parts) {
      record.set(part, offset);
      offset += part.length;
    }
    return record;
  }
  #push(part: Uint8Array) {
    this.#parts.push(part);
    this.#length += part.length;
  }
}

function writeFields(writer: Writer, record: TerminalRecord) {
  if (record.kind === "hello") {
    checkId(record.version, "version");
    if (record.version > 0xffff) outOfRange("version");
    checkId(record.maxRecordBytes, "maxRecordBytes");
    writer.u16(record.version);
    writer.u32(record.maxRecordBytes);
    return;
  }
  if (record.kind === "budget") {
    checkId(record.bytesPerSecond, "bytesPerSecond", 0);
    writer.u32(record.bytesPerSecond);
    return;
  }
  if (record.kind === "end") {
    writer.u8(codeOf(CHANNEL_END_REASONS, record.reason, "end reason") + 1);
    return;
  }
  checkId(record.mountId, "mountId");
  writer.u32(record.mountId);
  switch (record.kind) {
    case "mount": {
      const reference = terminalReferenceSchema.safeParse(record.reference);
      if (!reference.success) outOfRange("reference");
      if (!clientInstancePattern.test(record.clientInstance)) outOfRange("clientInstance");
      for (let at = 0; at < 32; at += 2)
        writer.u8(Number.parseInt(record.clientInstance.slice(at, at + 2), 16));
      writer.u8((record.visible ? 1 : 0) | (record.screenOnly ? 2 : 0));
      writer.str(reference.data.environmentId);
      writer.str(reference.data.coreId);
      writer.str(reference.data.terminalId);
      if (record.initialGrid && record.resume) outOfRange("mount mode");
      if (record.initialGrid) {
        const { cols, rows } = record.initialGrid;
        checkGrid(cols, rows);
        writer.u16(cols);
        writer.u16(rows);
      } else if (record.resume) {
        const cursor = record.resume.cursor;
        writer.u8(cursor ? 1 : 0);
        if (cursor) writer.cursor(cursor.id, cursor.offset);
      }
      return;
    }
    case "resume_started":
      writer.cursor(record.id, record.offset);
      writer.u8(record.snapshot ? 1 : 0);
      return;
    case "unmount":
    case "mounted":
      return;
    case "visibility":
      writer.u8(record.visible ? 1 : 0);
      return;
    case "take":
      checkId(record.takeId, "takeId");
      checkGrid(record.cols, record.rows);
      writer.u32(record.takeId);
      writer.u16(record.cols);
      writer.u16(record.rows);
      return;
    case "resize":
      checkId(record.epoch, "epoch");
      checkId(record.seq, "seq");
      checkGrid(record.cols, record.rows);
      writer.u32(record.epoch);
      writer.u32(record.seq);
      writer.u16(record.cols);
      writer.u16(record.rows);
      return;
    case "moved":
      checkId(record.seq, "seq", 0);
      checkGrid(record.cols, record.rows);
      writer.u32(record.seq);
      writer.u16(record.cols);
      writer.u16(record.rows);
      return;
    case "size":
      checkGrid(record.cols, record.rows);
      writer.u16(record.cols);
      writer.u16(record.rows);
      return;
    case "input":
      checkId(record.epoch, "epoch");
      checkId(record.seq, "seq");
      checkBytes(record.data, MAX_TERMINAL_INPUT_CHUNK_BYTES, "input");
      writer.u32(record.epoch);
      writer.u32(record.seq);
      writer.bytes(record.data);
      return;
    case "cell":
      checkCell(record.width, record.height);
      writer.u16(record.width);
      writer.u16(record.height);
      return;
    case "colors":
      checkColors(record);
      writer.u32(record.fg);
      writer.u32(record.bg);
      writer.u32(record.cursor);
      return;
    case "reply":
      checkId(record.epoch, "epoch");
      checkId(record.seq, "seq");
      checkBytes(record.data, MAX_TERMINAL_REPLY_BYTES, "reply");
      writer.u32(record.epoch);
      writer.u32(record.seq);
      writer.bytes(record.data);
      return;
    case "input_receipt":
      checkId(record.seq, "seq");
      writer.u32(record.seq);
      writer.u8(record.result === "accepted" ? 1 : 2);
      writer.u8(
        record.result === "accepted"
          ? 0
          : codeOf(INPUT_REJECTIONS, record.reason, "input rejection") + 1,
      );
      if (record.result === "accepted" && record.writtenAt !== undefined)
        writer.time(record.writtenAt);
      return;
    case "output":
      checkBytes(record.data, MAX_TERMINAL_OUTPUT_CHUNK_BYTES, "output");
      writer.bytes(record.data);
      return;
    case "file_upload":
      checkFileUpload(record);
      writer.u32(record.pasteId);
      writer.u32(record.epoch);
      writer.u32(record.total);
      writer.u32(record.offset);
      writer.str(record.name);
      writer.bytes(record.data);
      return;
    case "file_uploaded":
      checkId(record.pasteId, "pasteId");
      writer.u32(record.pasteId);
      writer.u8(codeOf(FILE_UPLOAD_STATUSES, record.result, "file upload result") + 1);
      if (record.result === "progress") {
        checkId(record.received, "uploaded bytes");
        writer.u32(record.received);
      }
      if (record.result === "done") writer.str(record.path, MAX_TERMINAL_UPLOAD_PATH_BYTES);
      return;
    case "image":
      checkImage(record);
      writer.u32(record.pasteId);
      writer.u32(record.epoch);
      writer.u32(record.seq);
      writer.u8(codeOf(terminalImageTypes, record.imageType, "image type") + 1);
      writer.u8((record.last ? 1 : 0) | (record.bracketed ? 2 : 0));
      writer.u32(record.total);
      writer.u32(record.offset);
      writer.bytes(record.data);
      return;
    case "unmounted":
      writer.u8(codeOf(UNMOUNT_REASONS, record.reason, "unmount reason") + 1);
      return;
    case "control":
      writeControl(writer, record);
      return;
    case "paste":
      checkId(record.pasteId, "pasteId");
      writer.u32(record.pasteId);
      writer.u8(codeOf(PASTE_RESULTS, record.result, "paste result") + 1);
      return;
    case "paste_cancel":
      checkId(record.pasteId, "pasteId");
      writer.u32(record.pasteId);
      return;
  }
}

function writeControl(writer: Writer, record: ControlRecord) {
  checkId(record.epoch, "epoch");
  checkId(record.takeId, "takeId", 0);
  const take = codeOf(TAKE_RESULTS, record.take, "take result");
  if ((record.takeId === 0) !== (take === 0)) outOfRange("take result");
  if (!statesControlGrid(record.take, record.grid !== undefined)) outOfRange("grid");
  if (record.viewers.length > MAX_RECORD_VIEWERS) outOfRange("viewers");
  writer.u32(record.epoch);
  writer.u32(record.takeId);
  writer.u8(take);
  writer.u8(record.grid ? 1 : 0);
  if (record.grid) {
    checkGrid(record.grid.cols, record.grid.rows);
    writer.u16(record.grid.cols);
    writer.u16(record.grid.rows);
  }
  writer.u8(codeOf(CONTROL_OWNERS, record.owner, "owner"));
  if (record.owner === "other") {
    writer.u8(record.sameDevice ? 1 : 0);
    writer.holder(record.holder);
  }
  writer.u8(record.viewers.length);
  for (const viewer of record.viewers) writer.holder(viewer);
}

/** Encode a single record (with length prefix). Throws `TerminalRecordError` if fields are out of range or payload is too large. */
export function encodeTerminalRecord(record: TerminalRecord): Uint8Array<ArrayBuffer> {
  const writer = new Writer();
  if (record.kind === "input" && record.trace) writer.u8(0x0c);
  else if (
    record.kind === "input_receipt" &&
    record.result === "accepted" &&
    record.writtenAt !== undefined
  )
    writer.u8(0x4a);
  else
    writer.u8(
      record.kind === "mount" && record.initialGrid
        ? 0x10
        : record.kind === "mount" && record.resume
          ? 0x0e
          : record.kind === "take" && record.resume
            ? 0x0f
            : TYPE_CODES[record.kind],
    );
  writeFields(writer, record);
  return writer.finish();
}

/** Encode multiple records into one contiguous byte buffer (to send multiple records at once). */
export function encodeTerminalRecords(records: readonly TerminalRecord[]): Uint8Array<ArrayBuffer> {
  const encoded = records.map(encodeTerminalRecord);
  const total = new Uint8Array(encoded.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of encoded) {
    total.set(part, offset);
    offset += part.length;
  }
  return total;
}
