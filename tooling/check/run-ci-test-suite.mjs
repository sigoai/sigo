import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { shardFlags, suiteEnv, suites } from "./ci-test-suites.mjs";
import { coverageDigest, playwrightEntries, vitestEntries } from "./test-shards.mjs";

function main([name, shard = "1"]) {
  const suite = Object.hasOwn(suites, name) ? suites[name] : undefined;
  if (!suite) throw new Error(`Unknown test suite ${name}`);
  const coverage = z
    .record(z.string(), z.array(z.hash("sha256")).min(1))
    .parse(JSON.parse(process.env.CI_TEST_COVERAGE || "{}"));
  const expected = coverage[name];
  const count = name === "test-web" ? (expected?.length ?? suite.count) : suite.count;
  const index = z.coerce.number().int().min(1).max(count).parse(shard);
  if ((expected || process.env.CI_TEST_COVERAGE) && expected?.length !== count) {
    throw new Error(`Missing coverage for ${name}: expected ${count} shard(s)`);
  }
  const [runner, ...args] = suite.command;
  const playwright = runner === "playwright";
  const env = suiteEnv(suite, process.env, false);
  const reportDir = mkdtempSync(join(tmpdir(), "sigo-ci-test-"));
  const report = playwright
    ? env.PLAYWRIGHT_JSON_OUTPUT_FILE || join(reportDir, "playwright.json")
    : join(reportDir, "vitest.json");
  try {
    const reporters = playwright
      ? ["--reporter=line,json"]
      : ["--reporter=default", "--reporter=./tooling/check/vitest-test-files-reporter.mjs"];
    const result = spawnSync(
      "pnpm",
      ["exec", runner, ...args, ...shardFlags(index, count), ...reporters],
      {
        env: { ...env, PLAYWRIGHT_JSON_OUTPUT_FILE: report, SIGO_VITEST_REPORT: report },
        stdio: "inherit",
      },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) return result.status ?? 1;
    if (expected) {
      const json = JSON.parse(readFileSync(report, "utf8"));
      const actual = playwright ? playwrightEntries(json) : vitestEntries(json);
      if (coverageDigest(actual) !== expected[index - 1]) {
        throw new Error(
          `${name} shard ${index}/${count} executed a different selection from discovery (${actual.length} identities)`,
        );
      }
      console.log(`Verified ${name} shard ${index}/${count}: ${actual.length} identities`);
    }
    return 0;
  } finally {
    rmSync(reportDir, { recursive: true, force: true });
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
