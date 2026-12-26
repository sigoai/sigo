import { expect, it } from "vitest";

import { missingChanges } from "../contract.ts";

it("says what the lists of a result leave out", () => {
  expect(
    missingChanges({
      files: [],
      totalFiles: 2,
      addedLines: 0,
      removedLines: 0,
      leftOut: [
        { path: "big", reason: "too_large" },
        { path: "lib", reason: "nested_repository" },
      ],
    }),
  ).toEqual([
    "2 more changed files are not listed.",
    "Not captured: big is too large.",
    "Not captured: lib is a repository of its own.",
  ]);
});
