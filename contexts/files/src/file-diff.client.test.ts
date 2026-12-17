import { describe, expect, test } from "vitest";

import {
  filesDiffAllKey,
  filesDiffFilePrefixKey,
  filesDiffQueryKey,
  filesDiffRootPrefixKey,
} from "./client.ts";

describe("Files diff query key helpers", () => {
  test("exports hierarchical diff query keys matching read keys", () => {
    expect(filesDiffAllKey("env-1")).toEqual(["environment", "env-1", "files", "diff"]);
    expect(filesDiffRootPrefixKey("env-1", "root-1")).toEqual([
      "environment",
      "env-1",
      "files",
      "diff",
      "root-1",
    ]);
    expect(filesDiffFilePrefixKey("env-1", "root-1", "src/a.ts")).toEqual([
      "environment",
      "env-1",
      "files",
      "diff",
      "root-1",
      "src/a.ts",
    ]);
    expect(filesDiffQueryKey("env-1", "root-1", "src/a.ts", 3)).toEqual([
      "environment",
      "env-1",
      "files",
      "diff",
      "root-1",
      "src/a.ts",
      3,
    ]);
  });
});
