import { z } from "zod";

import { plannedShardIds } from "./ci-shard-plan.mjs";

const e2e = ["playwright", "test", "--config", "tooling/tests/playwright.config.ts"];
const desktop = [...e2e, "--project=desktop"];
const web = [...e2e, "--project=web", "--forbid-only"];
const shards = plannedShardIds();
const imagePasteWeb = "@image-paste-web";

export const unitSuiteProjects = {
  "test-web": ["web"],
  "test-browser": [
    "secure-channel",
    "secure-channel-browser",
    "web-browser",
    "terminal-renderer",
    "terminal-view",
    "terminal-vt",
  ],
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
    env: { SIGO_RENDERER_NO_GPU: "1", VITEST_MAX_WORKERS: "2" },
  },
  "renderer-gpu": {
    command: [
      "vitest",
      "run",
      "--project",
      "terminal-renderer",
      "packages/terminal-renderer/src/frame-budget.test.ts",
    ],
    count: 1,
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
  "desktop-fixture": {
    job: "desktop",
    command: [...desktop, "--forbid-only", "desktop", "--grep-invert", "@package"],
    count: 1,
    env: { SIGO_TEST_DESKTOP: "1" },
  },
  "desktop-web-paste": {
    job: "desktop",
    command: [
      ...web,
      "--workers=1",
      "terminal-clipboard.spec.ts",
      "relay-image-paste.spec.ts",
      "--grep",
      imagePasteWeb,
    ],
    count: 1,
    realCore: true,
  },
  "desktop-native-paste": {
    job: "desktop",
    command: [
      ...desktop,
      "--forbid-only",
      "desktop-terminal-paste-key.spec.ts",
      "terminal-clipboard.spec.ts",
      "--grep",
      "@image-paste-desktop",
      "--repeat-each=8",
    ],
    count: 1,
    realCore: true,
    env: { SIGO_TEST_DESKTOP: "1" },
  },
  "desktop-switch": {
    job: "desktop",
    command: [
      ...desktop,
      "--forbid-only",
      "desktop-tui-continuity.spec.ts",
      "terminal-scene-continuity.spec.ts",
      "--grep-invert",
      "@switch-control",
    ],
    count: 1,
    realCore: true,
    env: { SIGO_TEST_DESKTOP: "1" },
  },
  "desktop-managed": {
    job: "desktop",
    command: [...desktop, "--forbid-only", "desktop-managed-host-daemon.spec.ts"],
    count: 1,
    realCore: true,
    env: { SIGO_TEST_DESKTOP: "1" },
  },
  "desktop-resize": {
    job: "desktop",
    command: [...desktop, "--forbid-only", "desktop-terminal-resize.spec.ts"],
    count: 1,
    realCore: true,
    env: { SIGO_TEST_DESKTOP: "1" },
  },
};

export function readPlannedJobs(value = "[]") {
  return z.array(z.string()).parse(JSON.parse(value));
}

export function selectSuite(name, jobs = []) {
  if (!Object.hasOwn(suites, name)) throw new Error(`Unknown test suite ${name}`);
  const suite = suites[name];
  // Desktop checks the Web clipboard cases along with its native cases when both jobs run.
  return name === "e2e-real-core" && jobs.includes("desktop")
    ? { ...suite, command: [...suite.command, "--grep-invert", imagePasteWeb] }
    : suite;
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
