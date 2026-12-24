import { MAX_TERMINAL_UPLOAD_PATH_BYTES } from "../file-upload-contract.ts";
import { outOfRange } from "./fields.ts";
import { MAX_RECORD_VIEWERS } from "./fields.ts";
import {
  CHANNEL_END_REASONS,
  CONTROL_OWNERS,
  FILE_UPLOAD_STATUSES,
  INPUT_REJECTIONS,
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
  PASTE_RESULTS,
  statesControlGrid,
  TAKE_RESULTS,
  UNMOUNT_REASONS,
  type ControlRecord,
  type DownstreamRecord,
  type InputReceipt,
} from "./format.ts";
import type { Reader } from "./reader-bytes.ts";

export function readDownstream(code: number, reader: Reader): DownstreamRecord {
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
    case 0x4d: {
      const seq = reader.u32();
      return { kind: "moved", mountId, seq, ...reader.grid() };
    }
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
  const stated = reader.u8();
  if (stated > 1) outOfRange("grid");
  const grid = stated ? reader.grid() : undefined;
  if (!statesControlGrid(take, grid !== undefined)) outOfRange("grid");
  const owner = reader.code(CONTROL_OWNERS, "owner", 0);
  const other = owner === "other" && {
    sameDevice: reader.flag("same device"),
    holder: reader.holder(),
  };
  const count = reader.u8();
  if (count > MAX_RECORD_VIEWERS) outOfRange("viewers");
  const viewers = Array.from({ length: count }, () => reader.holder());
  const base = {
    kind: "control",
    mountId,
    epoch,
    takeId,
    take,
    ...(grid && { grid }),
    viewers,
  } as const;
  if (other) return { ...base, owner: "other", ...other };
  if (owner === "other") return outOfRange("holder");
  return { ...base, owner };
}

export const DOWNSTREAM_CODES: ReadonlySet<number> = new Set([
  0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x4b, 0x4c, 0x4d,
]);
