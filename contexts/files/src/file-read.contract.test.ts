import { describe, expect, test } from "vitest";

import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_CHUNK_BYTES,
  FILES_IMAGE_MAX_BYTES,
  FILES_PREFETCH_DELAY_MS,
  FILES_PREFETCH_WINDOW_BYTES,
  FILES_TEXT_MAX_BYTES,
  FILES_TEXT_MAX_LINES,
  FilesFrameError,
  isPreviewableImageMime,
  type FilesFileReadMeta,
  type FilesRequestHeader,
  type FilesResponseHeader,
} from "./contract.ts";

describe("file.read wire contract", () => {
  test("publishes canonical ADR-0038 / ADR-0039 read limits and image MIME allowlist", () => {
    expect(FILES_TEXT_MAX_BYTES).toBe(512 * 1024);
    expect(FILES_TEXT_MAX_LINES).toBe(2_000);
    expect(FILES_IMAGE_MAX_BYTES).toBe(8 * 1024 * 1024);
    expect(FILES_CHUNK_BYTES).toBe(64 * 1024);
    expect(FILES_PREFETCH_DELAY_MS).toBe(120);
    expect(FILES_PREFETCH_WINDOW_BYTES).toBe(64 * 1024);

    for (const mime of ["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"]) {
      expect(isPreviewableImageMime(mime)).toBe(true);
    }
    for (const mime of ["image/tiff", "application/pdf", "text/html", "application/octet-stream"]) {
      expect(isPreviewableImageMime(mime)).toBe(false);
    }
  });

  test("round-trips file.read request, file.read.meta, and raw binary file.read.chunk frames", () => {
    const openReq: FilesRequestHeader = {
      id: 7,
      op: "file.read",
      root: "root-1",
      path: "apps/web/src/index.ts",
      purpose: "open",
    };
    const prefetchReq: FilesRequestHeader = {
      id: 8,
      op: "file.read",
      root: "root-1",
      path: "README.md",
      maxBytes: FILES_PREFETCH_WINDOW_BYTES,
      purpose: "prefetch",
    };
    for (const req of [openReq, prefetchReq]) {
      const decoded = decodeFilesFrame(encodeFilesFrame(req), "up");
      expect(decoded.header).toEqual(req);
      expect(decoded.payload.byteLength).toBe(0);
    }

    const meta: FilesFileReadMeta = {
      root: "root-1",
      path: "data/large.txt",
      size: 620_000,
      kind: "text",
      mime: "text/plain",
      lineCount: 2_000,
      totalLineCount: 2_600,
      truncated: true,
      gitState: "M",
      revision: 3,
      mtimeMs: 1_700_000_000_000,
      sensitive: false,
    };
    const metaResp: FilesResponseHeader = {
      id: 7,
      op: "file.read.meta",
      meta,
      done: false,
      partial: false,
    };
    const decodedMeta = decodeFilesFrame(encodeFilesFrame(metaResp), "down");
    expect(decodedMeta.header).toEqual(metaResp);
    expect(decodedMeta.payload.byteLength).toBe(0);

    // Raw binary chunk (no base64) preserves exact bytes including NUL and high bytes.
    const rawBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0a, 0xff]);
    const chunkResp: FilesResponseHeader = {
      id: 7,
      op: "file.read.chunk",
      seq: 0,
      done: true,
    };
    const decodedChunk = decodeFilesFrame(encodeFilesFrame(chunkResp, rawBytes), "down");
    expect(decodedChunk.header).toEqual(chunkResp);
    expect(Array.from(decodedChunk.payload)).toEqual(Array.from(rawBytes));
  });

  test("rejects invalid file.read frame fields", () => {
    const encodeRaw = (obj: unknown) => {
      const json = new TextEncoder().encode(JSON.stringify(obj));
      const frame = new Uint8Array(4 + json.byteLength);
      new DataView(frame.buffer).setUint32(0, json.byteLength, false);
      frame.set(json, 4);
      return frame;
    };

    // maxBytes exceeds FILES_IMAGE_MAX_BYTES
    expect(() =>
      decodeFilesFrame(
        encodeRaw({
          id: 1,
          op: "file.read",
          root: "r1",
          path: "a.txt",
          maxBytes: FILES_IMAGE_MAX_BYTES + 1,
        }),
        "up",
      ),
    ).toThrow(FilesFrameError);

    // Negative seq in file.read.chunk
    expect(() =>
      decodeFilesFrame(encodeRaw({ id: 1, op: "file.read.chunk", seq: -1, done: true }), "down"),
    ).toThrow(FilesFrameError);
  });
});
