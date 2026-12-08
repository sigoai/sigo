import { describe, expect, test } from "vitest";

import {
  collectAncestorDirs,
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_SEARCH_CHUNK_SIZE,
  FILES_SEARCH_DEADLINE_MS,
  FILES_SEARCH_DEBOUNCE_MS,
  FILES_SEARCH_MAX_QUERY_LENGTH,
  FILES_SEARCH_MAX_RESULTS,
  FilesFrameError,
  type FilesSearchChunkResponse,
  type FilesSearchRequest,
} from "./contract.ts";

describe("Files search wire contract", () => {
  test("exports expected search bounds and collects sorted unique ancestor directories", () => {
    expect(FILES_SEARCH_MAX_RESULTS).toBe(2_000);
    expect(FILES_SEARCH_DEADLINE_MS).toBeGreaterThanOrEqual(5_000);
    expect(FILES_SEARCH_MAX_QUERY_LENGTH).toBe(512);
    expect(FILES_SEARCH_CHUNK_SIZE).toBeGreaterThan(0);
    expect(FILES_SEARCH_DEBOUNCE_MS).toBeGreaterThan(0);

    expect(
      collectAncestorDirs([
        "apps/web/src/ui/pane-frame.tsx",
        "apps/web/src/features/workbench/pane-drop.ts",
        "README.md",
      ]),
    ).toEqual([
      "apps",
      "apps/web",
      "apps/web/src",
      "apps/web/src/features",
      "apps/web/src/features/workbench",
      "apps/web/src/ui",
    ]);
  });

  test("round-trips valid search request and search.chunk response frames", () => {
    const request: FilesSearchRequest = {
      id: 7,
      op: "search",
      root: "root-handle-1",
      query: "pane",
      limit: 500,
    };
    const decodedReq = decodeFilesFrame(encodeFilesFrame(request), "up");
    expect(decodedReq.header).toEqual(request);

    const response: FilesSearchChunkResponse = {
      id: 7,
      op: "search.chunk",
      root: "root-handle-1",
      seq: 0,
      entries: [
        {
          path: "apps/web/src/ui/pane-frame.tsx",
          kind: "file",
          matches: [[16, 20]],
        },
      ],
      ancestors: ["apps", "apps/web", "apps/web/src", "apps/web/src/ui"],
      done: true,
      totalMatches: 1,
      truncated: false,
    };
    const decodedRes = decodeFilesFrame(encodeFilesFrame(response), "down");
    expect(decodedRes.header).toEqual(response);
  });

  test("rejects search requests with invalid limit or query length and invalid match spans", () => {
    expect(() =>
      decodeFilesFrame(
        encodeFilesFrame({
          id: 1,
          op: "search",
          root: "r1",
          query: "a",
          limit: FILES_SEARCH_MAX_RESULTS + 1,
        }),
        "up",
      ),
    ).toThrow(FilesFrameError);

    expect(() =>
      decodeFilesFrame(
        encodeFilesFrame({
          id: 1,
          op: "search",
          root: "r1",
          query: "x".repeat(FILES_SEARCH_MAX_QUERY_LENGTH + 1),
        }),
        "up",
      ),
    ).toThrow(FilesFrameError);

    expect(() =>
      decodeFilesFrame(
        encodeFilesFrame({
          id: 1,
          op: "search.chunk",
          root: "r1",
          seq: 0,
          entries: [{ path: "a.ts", kind: "file", matches: [[3, 2]] }],
          ancestors: [],
          done: true,
          totalMatches: 1,
          truncated: false,
        }),
        "down",
      ),
    ).toThrow(FilesFrameError);
  });
});
