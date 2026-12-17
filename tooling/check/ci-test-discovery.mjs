import { execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import { promisify } from "node:util";

import { plannedShardIds } from "./ci-shard-plan.mjs";
import { readPlannedJobs, selectSuite, shardFlags, suiteEnv, suites } from "./ci-test-suites.mjs";
import { balanceE2eShards, loadE2eSuiteTimings } from "./e2e-shard-balance.mjs";
import {
  auditShardCoverage,
  coverageDigest,
  playwrightEntries,
  playwrightSpecGroups,
  vitestEntries,
} from "./test-shards.mjs";

const exec = promisify(execFile);

async function list(suite, flags) {
  const [runner, subcommand, ...args] = suite.command;
  const playwright = runner === "playwright";
  const env = suiteEnv(suite, process.env, true);
  delete env.PLAYWRIGHT_JSON_OUTPUT_FILE;
  const listArgs = playwright
    ? [subcommand, "--list", "--reporter=json"]
    : ["list", "--filesOnly", "--json"];
  const { stdout } = await exec("pnpm", ["exec", runner, ...listArgs, ...args, ...flags], {
    env,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  const report = JSON.parse(stdout);
  if (playwright) {
    return {
      entries: playwrightEntries(report),
      specGroups: playwrightSpecGroups(report),
    };
  }
  return { entries: vitestEntries(report), specGroups: null };
}

async function main() {
  const jobs = readPlannedJobs(
    process.env.CI_TEST_JOBS ??
      '["test-web","test-browser","renderer-gpu","e2e","e2e-real-core","gallery-linux","desktop"]',
  );
  const webCount = plannedShardIds(process.env.CI_WEB_SHARDS ?? "1")["test-web"].length;
  const selected = Object.entries(suites)
    .filter(([name, suite]) => jobs.includes(suite.job ?? name))
    .map(([name]) => {
      const suite = selectSuite(name, jobs);
      return { name, suite, count: name === "test-web" ? webCount : suite.count };
    });
  const requests = selected.flatMap(({ name, suite, count }) => [
    { name, suite, index: 0, count },
    ...(count > 1 && suite.sharding !== "lpt"
      ? Array.from({ length: count }, (_, index) => ({ name, suite, index: index + 1, count }))
      : []),
  ]);
  const results = new Map();
  // Bound concurrent runner startups while collecting independent shards.
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let request = requests.shift(); request; request = requests.shift()) {
        const { name, suite, index, count } = request;
        const flags = index === 0 ? [] : shardFlags(index, count);
        results.set(`${name}/${index}`, await list(suite, flags));
      }
    }),
  );
  const coverage = {};
  for (const { name, suite, count } of selected) {
    const full = results.get(`${name}/0`);
    const expected = full.entries;
    let shards;
    let shardSummary;
    let allowEmptyShards = false;
    if (count === 1) {
      shards = [expected];
      shardSummary = `${expected.length}`;
    } else if (suite.sharding === "lpt") {
      const timings = loadE2eSuiteTimings(name);
      const balanced = balanceE2eShards(full.specGroups, count, timings);
      shards = balanced.map((shard) => shard.entries);
      allowEmptyShards = full.specGroups.length < count;
      shardSummary = balanced
        .map(
          (shard) => `${shard.entries.length} (${shard.files.length}f, ${shard.estimatedSeconds}s)`,
        )
        .join(", ");
    } else {
      shards = Array.from(
        { length: count },
        (_, index) => results.get(`${name}/${index + 1}`).entries,
      );
      shardSummary = shards.map((shard) => shard.length).join(", ");
    }
    const problems = auditShardCoverage(expected, shards, { allowEmptyShards });
    if (problems.length) throw new Error(`${name} shard coverage failed:\n${problems.join("\n")}`);
    coverage[name] = shards.map(coverageDigest);
    console.error(
      `${name}: ${expected.length} identities across ${count} shard(s) [${shardSummary}]`,
    );
  }

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `coverage=${JSON.stringify(coverage)}\n`);
  } else {
    console.log(JSON.stringify(coverage, null, 2));
  }
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  if (error.stdout) {
    try {
      const report = JSON.parse(error.stdout);
      for (const problem of report.errors ?? []) console.error(problem.message);
    } catch {
      console.error(error.stdout);
    }
  }
  process.exitCode = 1;
}
