import { expect, test } from "vitest";

import { auditOrdinaryLaneDependencies, unitTestCacheArgs } from "./run-unit-tests.mjs";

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

test("ordinary lane rejects test tasks that transitively require the Rust terminal renderer build", () => {
  const tasks = [
    {
      task: "build",
      taskId: "@sigo/terminal-renderer#build",
      command: "tsdown && node scripts/build.ts",
      dependencies: [],
    },
    {
      task: "build",
      taskId: "@sigo/web#build",
      command: "vite build",
      dependencies: ["@sigo/terminal-renderer#build"],
    },
    {
      task: "test",
      taskId: "@sigo/desktop-electron#test",
      command: "vitest run",
      dependencies: ["@sigo/web#build"],
    },
    {
      task: "test",
      taskId: "@sigo/example-ordinary#test",
      command: "vitest run",
      dependencies: ["@sigo/web#build"],
    },
  ];
  expect(auditOrdinaryLaneDependencies(tasks)).toEqual([
    "@sigo/example-ordinary#test: ordinary lane runs without Rust; assign a non-ordinary lane because it depends on @sigo/terminal-renderer#build",
  ]);
});
