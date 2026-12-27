import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import { bundleInputs, WorkerBundles } from "./worker-bundles.ts";

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("bundle inputs are absolute paths resolved from the source map", () => {
  const root = mkdtempSync(join(tmpdir(), "sigo-bundles-"));
  roots.push(root);
  mkdirSync(join(root, "out/server"), { recursive: true });
  const map = join(root, "out/server/index.js.map");
  writeFileSync(map, JSON.stringify({ sources: ["../../contexts/tasks/src/server.ts"] }));
  expect(bundleInputs(map)).toEqual([join(root, "contexts/tasks/src/server.ts")]);
});

test("before a successful build any source or migration can trigger one, but tests and output cannot", () => {
  const bundles = new WorkerBundles("/repo", "/repo/out");
  expect(bundles.isInput("/repo/contexts/tasks/src/server.ts")).toBe(true);
  expect(bundles.isInput("/repo/apps/server/migrations/0001_a.sql")).toBe(true);
  expect(bundles.isInput("/repo/contexts/tasks/src/server.test.ts")).toBe(false);
  expect(bundles.isInput("/repo/contexts/tasks/dist/server.js")).toBe(false);
  expect(bundles.isInput("/repo/apps/server/node_modules/x/index.ts")).toBe(false);
});
