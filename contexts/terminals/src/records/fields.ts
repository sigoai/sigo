import { terminalUploadNameSchema } from "../file-upload-contract.ts";
// Shared internals for record encoding/decoding: type codes, field limits, and bounds checks. Not exported via `/contract`.
import { MAX_TERMINAL_IMAGE_BYTES, TERMINAL_IMAGE_CHUNK_BYTES } from "../image-paste-contract.ts";
import { TerminalRecordError, type TerminalRecord, type UpstreamRecord } from "./format.ts";

export const MAX_STRING_BYTES = 1024;
export const MAX_RECORD_VIEWERS = 32;
export const NULL_NAME = 0xffff;

export const TYPE_CODES: Readonly<Record<TerminalRecord["kind"], number>> = {
  mount: 0x01,
  unmount: 0x02,
  visibility: 0x03,
  take: 0x04,
  resize: 0x05,
  input: 0x06,
  image: 0x07,
  paste_cancel: 0x08,
  budget: 0x09,
  cell: 0x0a,
  reply: 0x0b,
  file_upload: 0x0d,
  colors: 0x11,
  hello: 0x41,
  mounted: 0x42,
  unmounted: 0x43,
  output: 0x44,
  size: 0x45,
  control: 0x46,
  paste: 0x47,
  end: 0x48,
  input_receipt: 0x49,
  file_uploaded: 0x4b,
  resume_started: 0x4c,
  moved: 0x4d,
};

/** 0x10 is retired. */
export const UPSTREAM_CODES: ReadonlySet<number> = new Set([
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17,
]);

export function outOfRange(detail: string): never {
  throw new TerminalRecordError("out_of_range", detail);
}

export function checkId(value: number, name: string, min = 1): void {
  if (!Number.isInteger(value) || value < min || value > 0xffffffff) outOfRange(name);
}

export function checkGrid(cols: number, rows: number): void {
  for (const value of [cols, rows])
    if (!Number.isInteger(value) || value < 1 || value > 0xffff) outOfRange("grid");
}

/** Cell size in device pixels: both sides 1..65535 (an unknown size is simply not sent). */
export function checkCell(width: number, height: number): void {
  for (const value of [width, height])
    if (!Number.isInteger(value) || value < 1 || value > 0xffff) outOfRange("cell");
}

/** Default colors as 0xRRGGBB: each 0..0xFFFFFF. */
export function checkColors(record: Extract<UpstreamRecord, { kind: "colors" }>): void {
  for (const value of [record.fg, record.bg, record.cursor])
    if (!Number.isInteger(value) || value < 0 || value > 0xffffff) outOfRange("colors");
}

export function checkBytes(data: Uint8Array, max: number, name: string): void {
  if (data.length > max) throw new TerminalRecordError("too_large", name);
  if (data.length === 0) outOfRange(name);
}

export function codeOf<T extends string>(values: readonly T[], value: T, name: string): number {
  const index = values.indexOf(value);
  if (index < 0) outOfRange(name);
  return index;
}

export function checkImage(record: Extract<UpstreamRecord, { kind: "image" }>): void {
  checkId(record.pasteId, "pasteId");
  checkId(record.epoch, "epoch");
  checkId(record.seq, "seq");
  checkBytes(record.data, TERMINAL_IMAGE_CHUNK_BYTES, "image chunk");
  checkId(record.total, "image total");
  checkId(record.offset, "image offset", 0);
  const end = record.offset + record.data.length;
  if (record.total > MAX_TERMINAL_IMAGE_BYTES || end > record.total) outOfRange("image range");
  if (record.last !== (end === record.total)) outOfRange("image last");
}

export function checkFileUpload(record: Extract<UpstreamRecord, { kind: "file_upload" }>): void {
  checkId(record.pasteId, "pasteId");
  checkId(record.epoch, "epoch");
  checkId(record.total, "upload total", 0);
  checkId(record.offset, "upload offset", 0);
  if (!terminalUploadNameSchema.safeParse(record.name).success) outOfRange("upload name");
  if (record.total > MAX_TERMINAL_IMAGE_BYTES || record.offset + record.data.length > record.total)
    outOfRange("upload range");
  if (record.total > 0) checkBytes(record.data, TERMINAL_IMAGE_CHUNK_BYTES, "upload chunk");
}
