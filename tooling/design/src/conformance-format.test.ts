import { describe, expect, test } from "vitest";

import { describeConformanceResult, summarizeConformance } from "./conformance-format.ts";
import type { ConformanceResult } from "./conformance.ts";

const result = (extra: Partial<ConformanceResult>): ConformanceResult => ({
  board: "ChatToolRow",
  file: "kind-same.dark.png",
  state: { kind: "same" },
  theme: "dark",
  fixture: "gallery:chat-tool-row",
  source: "gallery",
  platforms: ["web"],
  entries: [0],
  status: "pass",
  threshold: 0.02,
  diff: null,
  images: null,
  reason: null,
  ...extra,
});

const compared = {
  diff: {
    ratio: 0.005,
    pixels: 50,
    total: 10_000,
    boardSize: { width: 100, height: 100 },
    implementationSize: { width: 100, height: 100 },
    crop: null,
  },
  images: {
    board: "out/a.board.png",
    implementation: "out/a.implementation.png",
    diff: "out/a.diff.png",
    sideBySide: "out/a.side-by-side.png",
  },
};

describe("conformance result wording", () => {
  test("compared states give the differing share, the threshold and the side-by-side image", () => {
    expect(describeConformanceResult(result(compared))).toEqual({
      verdict: "pass",
      detail: "0.50% differ (threshold 2.00%) -> out/a.side-by-side.png",
    });
    expect(describeConformanceResult(result({ ...compared, status: "over-threshold" }))).toEqual({
      verdict: "over threshold",
      detail: "0.50% differ (threshold 2.00%) -> out/a.side-by-side.png",
    });
  });

  test("states that were not compared give their reason", () => {
    expect(
      describeConformanceResult(result({ status: "missing-implementation", reason: "No build" })),
    ).toEqual({ verdict: "missing implementation screenshot", detail: "No build" });
    expect(describeConformanceResult(result({ status: "exception", reason: "Native" }))).toEqual({
      verdict: "exception",
      detail: "Native",
    });
  });

  test("the summary counts every outcome", () => {
    expect(
      summarizeConformance({
        total: 4,
        pass: 1,
        "over-threshold": 1,
        "missing-implementation": 1,
        exception: 1,
      }),
    ).toBe(
      "4 state(s): 1 pass, 1 over threshold, 1 missing implementation screenshot, 1 exception(s)",
    );
  });
});
