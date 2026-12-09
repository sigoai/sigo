import assert from "node:assert/strict";

import { test } from "vitest";

import { plannedShardIds } from "./ci-shard-plan.mjs";
import { auditShardCoverage, coverageDigest } from "./test-shards.mjs";

const chromium = ["terminal.test.ts", "terminal-view (chromium)"];
const webkit = ["terminal.test.ts", "terminal-view (webkit)"];
const foreign = ["foreign.test.ts", "terminal-view (chromium)"];

test("requires one assignment for each file and browser instance", () => {
  assert.deepEqual(auditShardCoverage([chromium, webkit], [[chromium], [webkit]]), []);
  assert.deepEqual(auditShardCoverage([chromium, webkit], [[chromium], [chromium, foreign]]), [
    'Duplicate assignment ["terminal.test.ts","terminal-view (chromium)"]',
    'Unexpected assignment ["foreign.test.ts","terminal-view (chromium)"]',
    'Missing assignment ["terminal.test.ts","terminal-view (webkit)"]',
  ]);
  assert.deepEqual(auditShardCoverage([chromium], [[chromium], []]), ["Shard 2 is empty"]);
});

test("verifies actual report identities independently of execution order", () => {
  assert.equal(coverageDigest([chromium, webkit]), coverageDigest([webkit, chromium]));
  assert.notEqual(coverageDigest([chromium, webkit]), coverageDigest([chromium, chromium]));
  assert.notEqual(coverageDigest([chromium, webkit]), coverageDigest([chromium, webkit, chromium]));
});

test("uses the same complete shard matrix for planning and discovery", () => {
  assert.deepEqual(plannedShardIds(), {
    "test-web": [1],
    e2e: [1, 2, 3],
    "e2e-real-core": [1, 2, 3, 4, 5],
  });
  assert.deepEqual(plannedShardIds("4")["test-web"], [1, 2, 3, 4]);
  assert.throws(() => plannedShardIds("0"), /Web unit shard count/);
});
