import { describe, expect, test } from "vitest";

import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_CHANNEL_PROTOCOL,
  FILES_CHANNEL_VERSION,
  FilesFrameError,
  isSensitiveFilePath,
  MAX_FILES_FRAME_BYTES,
  MAX_FILES_HEADER_BYTES,
  validateRelativePath,
  type FilesRequestHeader,
  type FilesResponseHeader,
} from "./contract.ts";

describe("validateRelativePath", () => {
  test("accepts root, normal relative paths, dotfiles, spaces, and CJK names", () => {
    for (const value of [
      "",
      "README.md",
      "apps/web/src",
      ".env",
      ".agents/skills",
      "folder with spaces/中文文件.txt",
      "a/.hidden/file.ts",
    ]) {
      expect(validateRelativePath(value)).toEqual({ ok: true, path: value });
    }
  });

  test("rejects absolute paths, dot segments, backslashes, NUL, control chars, and empty segments", () => {
    for (const value of [
      "/",
      "/etc/passwd",
      "C:/Windows/System32",
      "c:foo",
      "a\\b",
      "..",
      "../secret",
      "a/../b",
      "a/..",
      ".",
      "./a",
      "a/./b",
      "a/",
      "a//b",
      "bad\0name",
      "bad\nname",
      "bad\rname",
      "bad\x1fname",
      "bad\x7fname",
      "a".repeat(4097),
    ]) {
      const result = validateRelativePath(value);
      expect(result.ok).toBe(false);
    }
  });
});

describe("isSensitiveFilePath", () => {
  test("matches ADR-0038 sensitive file patterns regardless of directory nesting", () => {
    for (const path of [
      ".env",
      ".env.local",
      "apps/web/.env.production",
      "certs/server.pem",
      "private.key",
      ".ssh/id_rsa",
      "id_ed25519",
      "bundle.p12",
      ".npmrc",
      "config/.netrc",
    ]) {
      expect(isSensitiveFilePath(path)).toBe(true);
    }
  });

  test("matches sensitive suffixes on bare names and ASCII case-insensitively", () => {
    for (const path of [
      ".pem",
      ".key",
      ".p12",
      "certs/.pem",
      "X.PEM",
      "a/b/Private.Key",
      "bundle.P12",
    ]) {
      expect(isSensitiveFilePath(path)).toBe(true);
    }
    for (const path of ["pem", "key", "p12", "certs/pem.txt", "monkey", "a/b/p12.md"]) {
      expect(isSensitiveFilePath(path)).toBe(false);
    }
  });

  test("does not flag ordinary source or documentation files", () => {
    for (const path of [
      "README.md",
      "src/env.ts",
      "src/key.ts",
      "src/identity.ts",
      "env.example",
    ]) {
      expect(isSensitiveFilePath(path)).toBe(false);
    }
  });
});

describe("Files channel binary frame codec", () => {
  test("exposes canonical path, protocol, and version constants", () => {
    expect(FILES_CHANNEL_PROTOCOL).toBe("sigo.files.v1");
    expect(FILES_CHANNEL_VERSION).toBe(1);
  });

  test("round-trips upstream request frames without payload", () => {
    const requests: FilesRequestHeader[] = [
      {
        id: 1,
        op: "root.open",
        reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
      },
      { id: 2, op: "dir.list", root: "root-abc", path: "apps/web" },
      { id: 3, op: "dir.list", root: "root-abc", path: "" },
      { id: 0, op: "cancel", targetId: 2 },
    ];
    for (const header of requests) {
      const encoded = encodeFilesFrame(header);
      const decoded = decodeFilesFrame(encoded, "up");
      expect(decoded.header).toEqual(header);
      expect(decoded.payload.byteLength).toBe(0);
    }
  });

  test("round-trips downstream response frames with optional raw binary payload", () => {
    const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
    const responses: FilesResponseHeader[] = [
      {
        id: 0,
        op: "hello",
        version: 1,
        maxFrameBytes: MAX_FILES_FRAME_BYTES,
        maxConcurrentOps: 8,
      },
      { id: 0, op: "end", reason: "access_revoked" },
      {
        id: 1,
        op: "root.open.ok",
        root: {
          handle: "r1",
          name: "sigo",
          kind: "git",
          branch: "main",
          isRemoteMachine: false,
          revision: 1,
        },
      },
      {
        id: 2,
        op: "dir.list.ok",
        root: "r1",
        path: "apps",
        entries: [
          {
            name: "web/src",
            path: "apps/web/src",
            kind: "dir",
            chain: ["web", "src"],
          },
          {
            name: "README.md",
            path: "apps/README.md",
            kind: "file",
            size: 128,
            ignored: false,
          },
          {
            name: "link",
            path: "apps/link",
            kind: "symlink",
          },
        ],
        truncated: false,
      },
      { id: 3, op: "error", code: "outside_root", message: "Target escapes root" },
    ];

    for (const header of responses) {
      const encoded = encodeFilesFrame(header, payload);
      const decoded = decodeFilesFrame(encoded, "down");
      expect(decoded.header).toEqual(header);
      expect(Array.from(decoded.payload)).toEqual(Array.from(payload));
    }
  });

  test("rejects malformed frames, invalid paths, oversized headers, and direction mismatches", () => {
    expect(() => decodeFilesFrame(new Uint8Array([0, 0]), "up")).toThrow(FilesFrameError);

    const badLen = new Uint8Array(8);
    new DataView(badLen.buffer).setUint32(0, MAX_FILES_HEADER_BYTES + 1, false);
    expect(() => decodeFilesFrame(badLen, "up")).toThrow(FilesFrameError);

    const truncated = new Uint8Array(6);
    new DataView(truncated.buffer).setUint32(0, 20, false);
    expect(() => decodeFilesFrame(truncated, "up")).toThrow(FilesFrameError);

    const badJson = new Uint8Array(6);
    new DataView(badJson.buffer).setUint32(0, 2, false);
    badJson.set(new TextEncoder().encode("{{"), 4);
    expect(() => decodeFilesFrame(badJson, "up")).toThrow(FilesFrameError);

    // Unknown op fails schema validation on decode.
    const unknownOpJson = new TextEncoder().encode(
      JSON.stringify({ id: 1, op: "unknown.op", root: "r1" }),
    );
    const unknownOpFrame = new Uint8Array(4 + unknownOpJson.byteLength);
    new DataView(unknownOpFrame.buffer).setUint32(0, unknownOpJson.byteLength, false);
    unknownOpFrame.set(unknownOpJson, 4);
    expect(() => decodeFilesFrame(unknownOpFrame, "up")).toThrow(FilesFrameError);

    // Upstream frame rejected when decoded as downstream.
    const upFrame = encodeFilesFrame({ id: 0, op: "cancel", targetId: 5 });
    expect(() => decodeFilesFrame(upFrame, "down")).toThrow(FilesFrameError);
  });
});
