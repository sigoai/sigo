import { describe, expect, test } from "vitest";

import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_DIFF_DEADLINE_MS,
  FILES_DIFF_MAX_BYTES,
  FILES_DIFF_MAX_PAYLOAD_BYTES,
  filesDiffHunksSchema,
  FilesFrameError,
  type FilesDiffHunk,
  type FilesFileDiffMeta,
  type FilesRequestHeader,
  type FilesResponseHeader,
} from "./contract.ts";

describe("file.diff wire contract", () => {
  test("publishes canonical ADR-0038 diff deadline and 512 KiB ceiling", () => {
    expect(FILES_DIFF_DEADLINE_MS).toBe(10_000);
    expect(FILES_DIFF_MAX_BYTES).toBe(512 * 1024);
    expect(FILES_DIFF_MAX_PAYLOAD_BYTES).toBeGreaterThanOrEqual(2 * 1024 * 1024);
  });

  test("round-trips file.diff request, file.diff.meta, and structured hunk payload chunks", () => {
    const req: FilesRequestHeader = {
      id: 12,
      op: "file.diff",
      root: "root-1",
      path: "apps/web/src/features/workbench/workspace-layout.tsx",
    };
    const decodedReq = decodeFilesFrame(encodeFilesFrame(req), "up");
    expect(decodedReq.header).toEqual(req);
    expect(decodedReq.payload.byteLength).toBe(0);

    const meta: FilesFileDiffMeta = {
      root: "root-1",
      path: "apps/web/src/features/workbench/workspace-layout.tsx",
      status: "modified",
      added: 2,
      removed: 1,
      binary: false,
      oversized: false,
      untracked: false,
      sensitive: false,
      revision: 4,
    };
    const metaResp: FilesResponseHeader = {
      id: 12,
      op: "file.diff.meta",
      meta,
      done: false,
    };
    const decodedMeta = decodeFilesFrame(encodeFilesFrame(metaResp), "down");
    expect(decodedMeta.header).toEqual(metaResp);

    const hunks: readonly FilesDiffHunk[] = [
      {
        header: "@@ -1,3 +1,4 @@",
        oldStart: 1,
        oldLines: 3,
        newStart: 1,
        newLines: 4,
        lines: [
          { kind: "context", oldLine: 1, newLine: 1, text: "const a = 1;" },
          { kind: "remove", oldLine: 2, newLine: null, text: "const b = 2;" },
          { kind: "add", oldLine: null, newLine: 2, text: "const b = 3;" },
          { kind: "add", oldLine: null, newLine: 3, text: "const c = 4;" },
        ],
      },
    ];
    expect(filesDiffHunksSchema.safeParse(hunks).success).toBe(true);

    const payload = new TextEncoder().encode(JSON.stringify(hunks));
    const chunkResp: FilesResponseHeader = {
      id: 12,
      op: "file.diff.chunk",
      seq: 0,
      done: true,
    };
    const decodedChunk = decodeFilesFrame(encodeFilesFrame(chunkResp, payload), "down");
    expect(decodedChunk.header).toEqual(chunkResp);
    expect(new TextDecoder().decode(decodedChunk.payload)).toBe(JSON.stringify(hunks));
  });

  test("rejects invalid file.diff meta and hunk payloads", () => {
    const encodeRaw = (obj: unknown) => {
      const json = new TextEncoder().encode(JSON.stringify(obj));
      const frame = new Uint8Array(4 + json.byteLength);
      new DataView(frame.buffer).setUint32(0, json.byteLength, false);
      frame.set(json, 4);
      return frame;
    };

    expect(() =>
      decodeFilesFrame(
        encodeRaw({
          id: 1,
          op: "file.diff.meta",
          meta: {
            root: "root-1",
            path: "../escape.ts",
            status: "modified",
            added: 1,
            removed: 0,
            binary: false,
            oversized: false,
            untracked: false,
            sensitive: false,
            revision: 1,
          },
          done: true,
        }),
        "down",
      ),
    ).toThrow(FilesFrameError);

    expect(
      filesDiffHunksSchema.safeParse([
        {
          header: "@@ -1,1 +1,1 @@",
          oldStart: -1,
          oldLines: 1,
          newStart: 1,
          newLines: 1,
          lines: [],
        },
      ]).success,
    ).toBe(false);
  });
});
