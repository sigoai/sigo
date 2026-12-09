import { expect, test } from "vitest";

import { unitTestCacheArgs } from "./run-unit-tests.mjs";

test("ordinary test runs reuse task results with no active overrides", () => {
  expect(unitTestCacheArgs({ env: {}, passthrough: [] })).toEqual([]);
});

test("an active external tool, evidence write, or local web config bypasses task caching", () => {
  const passthrough = ["SIGO_TEST_HC=hash", "SIGO_EVIDENCE_DIR=hash"];
  expect(unitTestCacheArgs({ env: { SIGO_TEST_HC: "/tmp/hc" }, passthrough })).toEqual([
    "--cache=local:,remote:",
  ]);
  expect(unitTestCacheArgs({ env: { SIGO_EVIDENCE_DIR: "/tmp/evidence" }, passthrough })).toEqual([
    "--cache=local:,remote:",
  ]);
  expect(unitTestCacheArgs({ env: {}, passthrough, hasWebEnvOverride: true })).toEqual([
    "--cache=local:,remote:",
  ]);
});

test("preserves the force flag when it can still write safe results", () => {
  expect(
    unitTestCacheArgs({
      env: { SIGO_TEST_HC: "" },
      passthrough: ["SIGO_TEST_HC=emptyHash"],
      args: ["--force"],
    }),
  ).toEqual(["--force"]);
});
