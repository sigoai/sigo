import { describe, expect, test } from "vitest";

import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_CHANGES_DEADLINE_MS,
  FILES_CHANGES_DEBOUNCE_MS,
  FILES_CHANGES_MIN_INTERVAL_MS,
  FilesFrameError,
} from "./contract.ts";

describe("Files working-tree changes contract", () => {
  test("exports ADR-0038 throttling and deadline constants", () => {
    expect(FILES_CHANGES_DEADLINE_MS).toBe(10_000);
    expect(FILES_CHANGES_DEBOUNCE_MS).toBe(300);
    expect(FILES_CHANGES_MIN_INTERVAL_MS).toBe(1_000);
  });

  test("encodes and decodes changes.watch, changes.watch.ok, and changes.event frames", () => {
    const reqBytes = encodeFilesFrame({ id: 9, op: "changes.watch", root: "root-1" });
    expect(decodeFilesFrame(reqBytes, "up").header).toEqual({
      id: 9,
      op: "changes.watch",
      root: "root-1",
    });

    const okBytes = encodeFilesFrame({ id: 9, op: "changes.watch.ok", root: "root-1" });
    expect(decodeFilesFrame(okBytes, "down").header).toEqual({
      id: 9,
      op: "changes.watch.ok",
      root: "root-1",
    });

    const eventHeader = {
      id: 9,
      op: "changes.event",
      root: "root-1",
      seq: 2,
      snapshot: {
        root: "root-1",
        isGitRepo: true,
        entries: [
          { path: "README.md", status: "modified", added: 3, removed: 1 },
          { path: "src/added.ts", status: "added", added: 10, removed: 0 },
          { path: "src/deleted.ts", status: "deleted", added: 0, removed: 4 },
          { path: "src/untracked.ts", status: "added", untracked: true, added: 5, removed: 0 },
          { path: "assets/icon.png", status: "added", binary: true, added: null, removed: null },
        ],
        summary: { fileCount: 5, added: 18, removed: 5 },
        unavailable: false,
      },
    } as const;
    const eventBytes = encodeFilesFrame(eventHeader);
    expect(decodeFilesFrame(eventBytes, "down").header).toEqual(eventHeader);

    const unavailableHeader = {
      id: 9,
      op: "changes.event",
      root: "root-1",
      seq: 3,
      snapshot: {
        root: "root-1",
        isGitRepo: true,
        entries: [{ path: "README.md", status: "modified", added: 3, removed: 1 }],
        summary: { fileCount: 1, added: 3, removed: 1 },
        unavailable: true,
        unavailableReason: "timeout",
      },
    } as const;
    expect(decodeFilesFrame(encodeFilesFrame(unavailableHeader), "down").header).toEqual(
      unavailableHeader,
    );
  });

  test("rejects malformed changes frames with FilesFrameError", () => {
    const encoder = new TextEncoder();
    const makeRaw = (header: unknown): Uint8Array => {
      const headerBytes = encoder.encode(JSON.stringify(header));
      const frame = new Uint8Array(4 + headerBytes.byteLength);
      new DataView(frame.buffer).setUint32(0, headerBytes.byteLength, false);
      frame.set(headerBytes, 4);
      return frame;
    };

    // Path traversal inside change entry must fail closed
    expect(() =>
      decodeFilesFrame(
        makeRaw({
          id: 1,
          op: "changes.event",
          root: "r1",
          seq: 1,
          snapshot: {
            root: "r1",
            isGitRepo: true,
            entries: [{ path: "../secret.txt", status: "modified", added: 1, removed: 0 }],
            summary: { fileCount: 1, added: 1, removed: 0 },
            unavailable: false,
          },
        }),
        "down",
      ),
    ).toThrow(FilesFrameError);

    // Negative line counts must fail closed
    expect(() =>
      decodeFilesFrame(
        makeRaw({
          id: 1,
          op: "changes.event",
          root: "r1",
          seq: 1,
          snapshot: {
            root: "r1",
            isGitRepo: true,
            entries: [{ path: "a.ts", status: "modified", added: -1, removed: 0 }],
            summary: { fileCount: 1, added: 0, removed: 0 },
            unavailable: false,
          },
        }),
        "down",
      ),
    ).toThrow(FilesFrameError);

    // Empty path must fail closed
    expect(() =>
      decodeFilesFrame(
        makeRaw({
          id: 1,
          op: "changes.event",
          root: "r1",
          seq: 1,
          snapshot: {
            root: "r1",
            isGitRepo: true,
            entries: [{ path: "", status: "added", added: 1, removed: 0 }],
            summary: { fileCount: 1, added: 1, removed: 0 },
            unavailable: false,
          },
        }),
        "down",
      ),
    ).toThrow(FilesFrameError);
  });
});
