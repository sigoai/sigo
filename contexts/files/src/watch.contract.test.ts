import { describe, expect, test } from "vitest";

import {
  decodeFilesFrame,
  encodeFilesFrame,
  FilesFrameError,
  parentRelativeDir,
} from "./contract.ts";

describe("Files watch contract", () => {
  test("encodes and decodes watch, watch.ok, and watch.event frames", () => {
    const reqBytes = encodeFilesFrame({ id: 7, op: "watch", root: "root-handle-1" });
    expect(decodeFilesFrame(reqBytes, "up").header).toEqual({
      id: 7,
      op: "watch",
      root: "root-handle-1",
    });

    const okBytes = encodeFilesFrame({ id: 7, op: "watch.ok", root: "root-handle-1" });
    expect(decodeFilesFrame(okBytes, "down").header).toEqual({
      id: 7,
      op: "watch.ok",
      root: "root-handle-1",
    });

    const eventBytes = encodeFilesFrame({
      id: 7,
      op: "watch.event",
      root: "root-handle-1",
      seq: 3,
      dirs: ["", "apps/web/src"],
      files: [
        { path: "README.md", kind: "update" },
        { path: "apps/web/src/new.ts", kind: "create" },
      ],
      gitMetaChanged: true,
      changesChanged: true,
      branch: "feat/watch",
    });
    expect(decodeFilesFrame(eventBytes, "down").header).toEqual({
      id: 7,
      op: "watch.event",
      root: "root-handle-1",
      seq: 3,
      dirs: ["", "apps/web/src"],
      files: [
        { path: "README.md", kind: "update" },
        { path: "apps/web/src/new.ts", kind: "create" },
      ],
      gitMetaChanged: true,
      changesChanged: true,
      branch: "feat/watch",
    });
  });

  test("rejects malformed watch frames with FilesFrameError", () => {
    const encoder = new TextEncoder();
    const makeRaw = (header: unknown): Uint8Array => {
      const headerBytes = encoder.encode(JSON.stringify(header));
      const frame = new Uint8Array(4 + headerBytes.byteLength);
      new DataView(frame.buffer).setUint32(0, headerBytes.byteLength, false);
      frame.set(headerBytes, 4);
      return frame;
    };

    // seq must be >= 1
    expect(() =>
      decodeFilesFrame(
        makeRaw({
          id: 1,
          op: "watch.event",
          root: "r1",
          seq: 0,
          dirs: [],
          files: [],
          gitMetaChanged: false,
          changesChanged: false,
        }),
        "down",
      ),
    ).toThrow(FilesFrameError);

    // Invalid relative path in dirs must fail closed
    expect(() =>
      decodeFilesFrame(
        makeRaw({
          id: 1,
          op: "watch.event",
          root: "r1",
          seq: 1,
          dirs: ["../escape"],
          files: [],
          gitMetaChanged: false,
          changesChanged: false,
        }),
        "down",
      ),
    ).toThrow(FilesFrameError);

    // Unknown file change kind must fail closed
    expect(() =>
      decodeFilesFrame(
        makeRaw({
          id: 1,
          op: "watch.event",
          root: "r1",
          seq: 1,
          dirs: [],
          files: [{ path: "a.ts", kind: "rename" }],
          gitMetaChanged: false,
          changesChanged: true,
        }),
        "down",
      ),
    ).toThrow(FilesFrameError);
  });

  test("parentRelativeDir computes canonical POSIX parent directories", () => {
    expect(parentRelativeDir("")).toBe("");
    expect(parentRelativeDir("README.md")).toBe("");
    expect(parentRelativeDir("src/index.ts")).toBe("src");
    expect(parentRelativeDir("apps/web/src/index.ts")).toBe("apps/web/src");
  });
});
