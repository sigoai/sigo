import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { test } from "vitest";

import { DEFAULT_E2E_TIMINGS_PATH } from "./e2e-shard-balance.mjs";
import { pruneTimings, specSecondsFromReport, updateTimings } from "./e2e-timings.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

test("every e2e timing entry names an existing spec file", () => {
  const document = JSON.parse(readFileSync(DEFAULT_E2E_TIMINGS_PATH, "utf8"));
  const stale = Object.entries(document.suites).flatMap(([suite, { files }]) =>
    Object.keys(files)
      .filter((file) => !existsSync(join(REPO_ROOT, file)))
      .map((file) => `${suite}: ${file}`),
  );
  assert.deepEqual(stale, [], "Run `pnpm e2e:timings --prune` to drop deleted specs");
});

const report = {
  suites: [
    {
      title: "alpha.spec.ts",
      file: "alpha.spec.ts",
      specs: [{ title: "a", tests: [{ results: [{ duration: 1000 }, { duration: 1500 }] }] }],
      suites: [
        {
          title: "nested",
          specs: [{ title: "b", tests: [{ results: [{ duration: 500 }] }] }],
          suites: [],
        },
      ],
    },
    {
      title: "beta.spec.ts",
      file: "beta.spec.ts",
      specs: [{ title: "c", tests: [{ results: [] }] }],
      suites: [],
    },
  ],
};

test("spec seconds sum the final attempt of every test, including nested describes", () => {
  assert.deepEqual(
    specSecondsFromReport(report),
    new Map([
      ["tooling/tests/alpha.spec.ts", 2],
      ["tooling/tests/beta.spec.ts", 0],
    ]),
  );
});

test("updating a suite replaces measured specs, keeps unmeasured live specs, and drops deleted specs", () => {
  const document = {
    version: 1,
    suites: {
      e2e: {
        defaultSeconds: 8,
        files: {
          "tooling/tests/alpha.spec.ts": 30,
          "tooling/tests/gamma.spec.ts": 4,
          "tooling/tests/deleted.spec.ts": 9,
        },
      },
      other: { defaultSeconds: 5, files: { "tooling/tests/deleted.spec.ts": 1 } },
    },
  };
  const exists = (file) => !file.includes("deleted");
  const second = structuredClone(report);
  second.suites[0].specs[0].tests[0].results = [{ duration: 3500 }];

  assert.deepEqual(
    updateTimings(document, { suite: "e2e", reports: [report, second], exists, source: "local" }),
    {
      version: 1,
      source: "local",
      suites: {
        e2e: {
          defaultSeconds: 8,
          files: {
            "tooling/tests/alpha.spec.ts": 3,
            "tooling/tests/beta.spec.ts": 0,
            "tooling/tests/gamma.spec.ts": 4,
          },
        },
        other: { defaultSeconds: 5, files: {} },
      },
    },
  );
  assert.deepEqual(pruneTimings(document, exists).suites.e2e.files, {
    "tooling/tests/alpha.spec.ts": 30,
    "tooling/tests/gamma.spec.ts": 4,
  });
});
