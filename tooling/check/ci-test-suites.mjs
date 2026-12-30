import os from "node:os";

import { z } from "zod";

import { plannedShardIds } from "./ci-shard-plan.mjs";

const e2e = ["playwright", "test", "--config", "tooling/tests/playwright.config.ts"];
const desktop = [...e2e, "--project=desktop-native"];
const web = [...e2e, "--project=web", "--forbid-only"];
const shards = plannedShardIds();

// Each package test can start multiple Vitest workers and browser, Worker or Git subprocesses.
export const testConcurrency = Math.max(
  1,
  Math.min(process.platform === "darwin" ? 2 : 4, Math.floor(os.availableParallelism() / 2)),
);

export const unitSuiteProjects = {
  "test-web": ["web"],
  "test-browser": ["secure-channel", "secure-channel-browser", "web-browser"],
};

function vitestRun(projects) {
  return ["vitest", "run", ...projects.flatMap((project) => ["--project", project])];
}

export const suites = {
  "test-web": {
    command: vitestRun(unitSuiteProjects["test-web"]),
    count: 1,
    env: { VITE_SIGO_TEST_HOOKS: "1", VITEST_MAX_WORKERS: "2" },
  },
  "test-browser": {
    command: vitestRun(unitSuiteProjects["test-browser"]),
    count: 1,
    env: { VITEST_MAX_WORKERS: "2" },
  },
  e2e: {
    command: web,
    count: shards.e2e.length,
    sharding: "lpt",
    env: { SIGO_TEST_SOFTWARE_WEBGL: "1" },
  },
  "e2e-real-core": {
    // SIGO_TEST_HC enables the fixed-RTT Relay experience budgets in this Web suite.
    // SIGO_TEST_PERF remains unset because frame budgets require dedicated hardware.
    command: web,
    count: shards["e2e-real-core"].length,
    sharding: "lpt",
    env: { SIGO_TEST_WORKERS: "1" },
    realCore: true,
  },
  "gallery-linux": {
    command: [
      "playwright",
      "test",
      "--config",
      "tooling/tests/playwright-gallery.config.ts",
      "--forbid-only",
    ],
    count: 1,
    env: { SIGO_GALLERY_SCREENSHOTS: "linux" },
  },
  "desktop-native": {
    job: "desktop",
    command: [...desktop, "--forbid-only"],
    count: 1,
    realCore: true,
    env: { SIGO_TEST_DESKTOP_NATIVE: "1" },
  },
};

export function readPlannedJobs(value = "[]") {
  return z.array(z.string()).parse(JSON.parse(value));
}

export function selectSuite(name, _jobs = []) {
  if (!Object.hasOwn(suites, name)) throw new Error(`Unknown test suite ${name}`);
  return suites[name];
}

export function shardFlags(index, count) {
  return count > 1 ? [`--shard=${index}/${count}`] : [];
}

export function suiteEnv(suite, env, listing) {
  const clean = { ...env };
  if (suite.realCore) {
    // Listing only registers tests. Execution must use the isolated core provisioned by the runner.
    if (listing) clean.SIGO_TEST_HC ??= "/ci/list-only/hc";
    else if (!clean.SIGO_TEST_HC)
      throw new Error("SIGO_TEST_HC is required for the real-core suite");
  } else {
    delete clean.SIGO_TEST_HC;
  }
  return { ...clean, ...suite.env };
}
