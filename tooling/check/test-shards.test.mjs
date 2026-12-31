import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { test } from "vitest";

import { plannedShardIds } from "./ci-shard-plan.mjs";
import { selectSuite } from "./ci-test-suites.mjs";
import { balanceE2eShards, loadE2eSuiteTimings, resolveSpecWeight } from "./e2e-shard-balance.mjs";
import {
  auditShardCoverage,
  coverageDigest,
  playwrightEntries,
  playwrightSpecGroups,
} from "./test-shards.mjs";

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
  assert.deepEqual(
    auditShardCoverage([chromium], [[chromium], []], { allowEmptyShards: true }),
    [],
  );
});

test("verifies actual report identities independently of execution order", () => {
  assert.equal(coverageDigest([chromium, webkit]), coverageDigest([webkit, chromium]));
  assert.notEqual(coverageDigest([chromium, webkit]), coverageDigest([chromium, chromium]));
  assert.notEqual(coverageDigest([chromium, webkit]), coverageDigest([chromium, webkit, chromium]));
});

test("uses the same complete shard matrix for planning and discovery", () => {
  assert.deepEqual(plannedShardIds(), {
    "test-web": [1],
    "test-server": [1, 2, 3],
    "rust-test": [1, 2, 3, 4],
    e2e: [1, 2, 3, 4, 5],
    "e2e-real-core": [1, 2, 3, 4, 5, 6, 7],
  });
  assert.deepEqual(plannedShardIds("4")["test-web"], [1, 2, 3, 4]);
  assert.throws(() => plannedShardIds("0"), /Web unit shard count/);
});

test("balances spec files by LPT weight while keeping all tests in a file together", () => {
  const entries = [
    ["tooling/tests/a.spec.ts", "web", "a-1"],
    ["tooling/tests/a.spec.ts", "web", "a-2"],
    ["tooling/tests/b.spec.ts", "web", "b-1"],
    ["tooling/tests/c.spec.ts", "web", "c-1"],
    ["tooling/tests/d.spec.ts", "web", "d-1"],
    ["tooling/tests/e.spec.ts", "web", "e-1"],
    ["tooling/tests/f.spec.ts", "web", "f-1"],
  ];
  const timings = {
    defaultSeconds: 10,
    files: {
      "tooling/tests/a.spec.ts": 100,
      "tooling/tests/b.spec.ts": 90,
      "tooling/tests/c.spec.ts": 60,
      "tooling/tests/d.spec.ts": 50,
      "tooling/tests/e.spec.ts": 40,
      "tooling/tests/f.spec.ts": 30,
    },
  };

  const shards = balanceE2eShards(entries, 3, timings);
  assert.equal(shards.length, 3);
  assert.deepEqual(
    shards.map((shard) => ({
      index: shard.index,
      files: shard.files,
      estimatedSeconds: shard.estimatedSeconds,
    })),
    [
      {
        index: 1,
        files: ["tooling/tests/a.spec.ts", "tooling/tests/f.spec.ts"],
        estimatedSeconds: 130,
      },
      {
        index: 2,
        files: ["tooling/tests/b.spec.ts", "tooling/tests/e.spec.ts"],
        estimatedSeconds: 130,
      },
      {
        index: 3,
        files: ["tooling/tests/c.spec.ts", "tooling/tests/d.spec.ts"],
        estimatedSeconds: 110,
      },
    ],
  );
  // Both tests from a.spec.ts stay on shard 1 together.
  assert.deepEqual(shards[0].entries, [
    ["tooling/tests/a.spec.ts", "web", "a-1"],
    ["tooling/tests/a.spec.ts", "web", "a-2"],
    ["tooling/tests/f.spec.ts", "web", "f-1"],
  ]);
  assert.deepEqual(
    auditShardCoverage(
      entries,
      shards.map((shard) => shard.entries),
    ),
    [],
  );
});

test("breaks equal-weight ties deterministically by ASCII path regardless of input order", () => {
  const filesA = [
    "tooling/tests/z.spec.ts",
    "tooling/tests/a.spec.ts",
    "tooling/tests/M.spec.ts",
    "tooling/tests/b.spec.ts",
  ];
  const filesB = filesA.toReversed();
  const timings = { defaultSeconds: 12, files: {} };

  const first = balanceE2eShards(filesA, 2, timings);
  const second = balanceE2eShards(filesB, 2, timings);
  assert.deepEqual(first, second);
  // ASCII order puts uppercase "M" before lowercase "a", "b", "z".
  assert.deepEqual(first[0].files, ["tooling/tests/M.spec.ts", "tooling/tests/b.spec.ts"]);
  assert.deepEqual(first[1].files, ["tooling/tests/a.spec.ts", "tooling/tests/z.spec.ts"]);
});

test("uses defaultSeconds or median weight for unknown new spec files", () => {
  const structured = {
    defaultSeconds: 15,
    files: { "tooling/tests/known.spec.ts": 42 },
  };
  assert.equal(resolveSpecWeight("tooling/tests/known.spec.ts", structured), 42);
  assert.equal(resolveSpecWeight("known.spec.ts", structured), 42);
  assert.equal(resolveSpecWeight("tooling/tests/brand-new.spec.ts", structured), 15);

  const plainMap = {
    "tooling/tests/fast.spec.ts": 4,
    "tooling/tests/mid.spec.ts": 12,
    "tooling/tests/slow.spec.ts": 80,
  };
  assert.equal(resolveSpecWeight("tooling/tests/brand-new.spec.ts", plainMap), 12);
});

test("handles fewer spec files than shard count gracefully without crashing", () => {
  const entries = [
    ["tooling/tests/only-a.spec.ts", "web", "1"],
    ["tooling/tests/only-b.spec.ts", "web", "2"],
  ];
  const shards = balanceE2eShards(entries, 5, { defaultSeconds: 10, files: {} });
  assert.equal(shards.length, 5);
  assert.deepEqual(
    shards.map((shard) => shard.files.length),
    [1, 1, 0, 0, 0],
  );
  assert.deepEqual(
    auditShardCoverage(
      entries,
      shards.map((shard) => shard.entries),
      { allowEmptyShards: true },
    ),
    [],
  );
  assert.equal(typeof coverageDigest([]), "string");
  assert.equal(coverageDigest([]).length, 64);
});

test("groups helper-backed Playwright specs under their top-level spec file", () => {
  const report = {
    config: { rootDir: `${process.cwd()}/tooling/tests` },
    errors: [],
    suites: [
      {
        file: "workbench-contract.spec.ts",
        suites: [
          {
            file: "workbench-contract/cases.ts",
            specs: [
              { id: "c1", file: "workbench-contract/cases.ts", tests: [{ projectName: "web" }] },
              { id: "c2", file: "workbench-contract/cases.ts", tests: [{ projectName: "web" }] },
            ],
          },
        ],
      },
      {
        file: "approval.spec.ts",
        specs: [{ id: "a1", file: "approval.spec.ts", tests: [{ projectName: "web" }] }],
      },
    ],
  };

  const groups = playwrightSpecGroups(report);
  assert.deepEqual(
    groups.map((group) => ({ file: group.file, count: group.entries.length })),
    [
      { file: "tooling/tests/workbench-contract.spec.ts", count: 2 },
      { file: "tooling/tests/approval.spec.ts", count: 1 },
    ],
  );
  const shards = balanceE2eShards(groups, 2, {
    defaultSeconds: 10,
    files: {
      "tooling/tests/workbench-contract.spec.ts": 12,
      "tooling/tests/approval.spec.ts": 30,
    },
  });
  assert.deepEqual(
    auditShardCoverage(
      playwrightEntries(report),
      shards.map((shard) => shard.entries),
    ),
    [],
  );
});

test("loads checked-in e2e timing baselines and achieves balanced LPT partitions", () => {
  const specCount = readdirSync(fileURLToPath(new URL("../tests", import.meta.url))).filter(
    (file) => file.endsWith(".spec.ts"),
  ).length;
  for (const [suiteName, shardCount] of [
    ["e2e", 5],
    ["e2e-real-core", 7],
  ]) {
    const timings = loadE2eSuiteTimings(suiteName);
    const files = Object.keys(timings.files);
    // Missing specs fall back to defaultSeconds; refresh with `pnpm e2e:timings` when coverage drops.
    assert.ok(
      files.length * 2 >= specCount,
      `${suiteName} timings cover ${files.length} of ${specCount} spec files`,
    );
    const shards = balanceE2eShards(files, shardCount, timings);
    const loads = shards.map((shard) => shard.estimatedSeconds);
    const maxLoad = Math.max(...loads);
    const minLoad = Math.min(...loads);
    // Spread across balanced shards stays tight (within 5% of max load).
    assert.ok(
      maxLoad - minLoad <= maxLoad * 0.05,
      `${suiteName} shard loads should be balanced: [${loads.join(", ")}]`,
    );
  }
});

test("enables LPT sharding only for e2e and e2e-real-core", () => {
  assert.equal(selectSuite("test-web", ["test-web"]).sharding, undefined);
  assert.equal(selectSuite("e2e", ["e2e"]).sharding, "lpt");
  const realCoreWithDesktop = selectSuite("e2e-real-core", ["e2e-real-core", "desktop"]);
  assert.equal(realCoreWithDesktop.sharding, "lpt");
  assert.deepEqual(realCoreWithDesktop.command.slice(-2), ["--project=web", "--forbid-only"]);
});
