import { describe, expect, test } from "vitest";

import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_MAX_OPEN_WATCHED_FILES,
  FILES_REMOTE_POLL_INTERVAL_MS,
  FilesFrameError,
} from "./contract.ts";

describe("remote Files channel contract", () => {
  test("exports 2s remote poll interval and round-trips visibility and open_files frames", () => {
    expect(FILES_REMOTE_POLL_INTERVAL_MS).toBe(2_000);
    expect(FILES_MAX_OPEN_WATCHED_FILES).toBe(32);

    const visFrame = encodeFilesFrame({ id: 0, op: "visibility", visible: false });
    expect(decodeFilesFrame(visFrame, "up").header).toEqual({
      id: 0,
      op: "visibility",
      visible: false,
    });

    const openFrame = encodeFilesFrame({
      id: 0,
      op: "open_files",
      root: "root-remote-1",
      paths: ["README.md", "src/index.ts"],
    });
    expect(decodeFilesFrame(openFrame, "up").header).toEqual({
      id: 0,
      op: "open_files",
      root: "root-remote-1",
      paths: ["README.md", "src/index.ts"],
    });
  });

  test("rejects unsafe relative paths or excessive path counts in open_files frames", () => {
    const badPathBytes = encodeRawHeader({
      id: 0,
      op: "open_files",
      root: "r1",
      paths: ["../etc/passwd"],
    });
    expect(() => decodeFilesFrame(badPathBytes, "up")).toThrow(FilesFrameError);

    const tooManyBytes = encodeRawHeader({
      id: 0,
      op: "open_files",
      root: "r1",
      paths: Array.from({ length: FILES_MAX_OPEN_WATCHED_FILES + 1 }, (_, i) => `f${i}.txt`),
    });
    expect(() => decodeFilesFrame(tooManyBytes, "up")).toThrow(FilesFrameError);
  });
});

function encodeRawHeader(header: object): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(4 + json.byteLength);
  new DataView(out.buffer).setUint32(0, json.byteLength, false);
  out.set(json, 4);
  return out;
}
