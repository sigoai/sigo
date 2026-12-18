import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { readPlannedJobs, selectSuite, shardFlags, suiteEnv } from "./ci-test-suites.mjs";
import { balanceE2eShards, loadE2eSuiteTimings } from "./e2e-shard-balance.mjs";
import {
  coverageDigest,
  playwrightEntries,
  playwrightSpecGroups,
  vitestEntries,
} from "./test-shards.mjs";

function listPlaywrightSpecGroups(suite) {
  const [runner, subcommand, ...args] = suite.command;
  const env = suiteEnv(suite, process.env, true);
  delete env.PLAYWRIGHT_JSON_OUTPUT_FILE;
  const result = spawnSync(
    "pnpm",
    ["exec", runner, subcommand, "--list", "--reporter=json", ...args],
    {
      env,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = result.stderr?.trim() || result.stdout?.trim() || `exit ${result.status}`;
    throw new Error(`Failed to list Playwright specs: ${detail}`);
  }
  return playwrightSpecGroups(JSON.parse(result.stdout));
}

export function selectBalancedShard(name, specGroups, index, count, timingsPath) {
  const timings = loadE2eSuiteTimings(name, timingsPath);
  const balanced = balanceE2eShards(specGroups, count, timings);
  return balanced[index - 1];
}

function writeEmptyPlaywrightReport(path) {
  writeFileSync(
    path,
    `${JSON.stringify({
      config: {},
      suites: [],
      errors: [],
      stats: { expected: 0, skipped: 0, unexpected: 0, flaky: 0, duration: 0 },
    })}\n`,
  );
}

function main([name, shard = "1"]) {
  const suite = selectSuite(name, readPlannedJobs(process.env.CI_TEST_JOBS));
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
    let selectionArgs;
    if (playwright && suite.sharding === "lpt" && count > 1) {
      const specGroups = listPlaywrightSpecGroups(suite);
      const selectedShard = selectBalancedShard(name, specGroups, index, count);
      if (selectedShard.files.length === 0) {
        if (env.PLAYWRIGHT_JSON_OUTPUT_FILE) writeEmptyPlaywrightReport(report);
        if (expected && coverageDigest([]) !== expected[index - 1]) {
          throw new Error(
            `${name} shard ${index}/${count} has no assigned specs but discovery expected non-empty coverage`,
          );
        }
        console.log(
          `Verified ${name} shard ${index}/${count}: 0 identities (no spec files assigned)`,
        );
        return 0;
      }
      console.log(
        `Balanced ${name} shard ${index}/${count}: ${selectedShard.files.length} spec file(s), est. ${selectedShard.estimatedSeconds}s`,
      );
      selectionArgs = selectedShard.files;
    } else {
      selectionArgs = shardFlags(index, count);
    }

    const reporters = playwright
      ? ["--reporter=line,json"]
      : ["--reporter=default", "--reporter=./tooling/check/vitest-test-files-reporter.mjs"];
    const result = spawnSync("pnpm", ["exec", runner, ...args, ...selectionArgs, ...reporters], {
      env: { ...env, PLAYWRIGHT_JSON_OUTPUT_FILE: report, SIGO_VITEST_REPORT: report },
      stdio: "inherit",
    });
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
