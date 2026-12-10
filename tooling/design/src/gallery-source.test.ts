import { describe, expect, test } from "vitest";

import { matchGalleryState } from "./gallery-source.ts";

describe("Gallery state block matching", () => {
  const codes = [
    "requestMode=options",
    "requestMode=terminal",
    "requestMode=options settled",
    "settled device=null",
    "activity=agents",
  ];

  test("picks the block whose axis=value pairs all agree with the board state, preferring the most specific", () => {
    expect(matchGalleryState(codes, { requestMode: "options", settled: "false" })).toBe(
      "requestMode=options",
    );
    expect(matchGalleryState(codes, { requestMode: "options", settled: "true" })).toBe(
      "requestMode=options settled",
    );
    expect(matchGalleryState(codes, { requestMode: "terminal", activity: "none" })).toBe(
      "requestMode=terminal",
    );
  });

  test("a block that contradicts any axis of the state, or shares none, is not a match", () => {
    expect(matchGalleryState(codes, { activity: "none" })).toBeUndefined();
    expect(
      matchGalleryState(["kind=command status=done expanded=true"], {
        kind: "command",
        status: "done",
        expanded: "false",
      }),
    ).toBeUndefined();
    expect(matchGalleryState(["Send only"], { state: "idle" })).toBeUndefined();
  });
});
