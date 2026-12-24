import { TERMINAL_IMAGE_CHUNK_BYTES, terminalImageTypes } from "../image-paste-contract.ts";
import { terminalReferenceSchema } from "../reference.ts";
import { checkCell, checkColors, checkFileUpload, checkImage, outOfRange } from "./fields.ts";
import {
  MAX_TERMINAL_INPUT_CHUNK_BYTES,
  MAX_TERMINAL_REPLY_BYTES,
  type UpstreamRecord,
} from "./format.ts";
import type { Reader } from "./reader-bytes.ts";

export function readUpstream(code: number, reader: Reader): UpstreamRecord {
  if (code === 0x09) return { kind: "budget", bytesPerSecond: reader.u32() };
  const mountId = reader.id("mountId");
  switch (code) {
    case 0x01:
    case 0x0e:
    case 0x10: {
      const clientInstance = reader.hex(16);
      const flags = reader.u8();
      if (flags > 3) outOfRange("mount flags");
      const reference = terminalReferenceSchema.safeParse({
        environmentId: reader.str(),
        coreId: reader.str(),
        terminalId: reader.str(),
      });
      if (!reference.success) outOfRange("reference");
      return {
        kind: "mount",
        mountId,
        clientInstance,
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
      const seq = reader.id("seq");
      return { kind: "resize", mountId, epoch, seq, ...reader.grid() };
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
    case 0x11: {
      const record = {
        kind: "colors",
        mountId,
        fg: reader.u32(),
        bg: reader.u32(),
        cursor: reader.u32(),
      } as const;
      checkColors(record);
      return record;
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
