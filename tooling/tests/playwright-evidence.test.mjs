import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { test } from "vitest";

import { summarizePlaywright } from "../check/playwright-summary.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PLAYWRIGHT_CONFIG = join(REPO_ROOT, "tooling/tests/playwright.config.ts");

function createTempSuite(specSource) {
  const dir = mkdtempSync(join(tmpdir(), "sigo-pw-evidence-"));
  const specPath = join(dir, "always-fail.spec.ts");
  const configPath = join(dir, "playwright.config.ts");
  writeFileSync(join(dir, "package.json"), '{"type": "module"}\n');
  symlinkSync(join(REPO_ROOT, "node_modules"), join(dir, "node_modules"));
  writeFileSync(specPath, specSource);
  writeFileSync(
    configPath,
    [
      'import { defineConfig } from "@playwright/test";',
      `import suite from ${JSON.stringify(PLAYWRIGHT_CONFIG)};`,
      "export default defineConfig({",
      "  ...suite,",
      '  testDir: ".",',
      '  outputDir: "./test-results",',
      "});",
      "",
    ].join("\n"),
  );
  return { dir, specPath, configPath };
}

function runPlaywright(args, envOverrides = {}) {
  const env = { ...process.env };
  delete env.CI;
  delete env.SIGO_TEST_TRACE;
  delete env.SIGO_CHECK_PLAYWRIGHT_REPORT;
  delete env.PLAYWRIGHT_JSON_OUTPUT_FILE;
  Object.assign(env, envOverrides);
  const result = spawnSync("pnpm", ["exec", "playwright", "test", ...args], {
    cwd: REPO_ROOT,
    env,
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    output: `${result.stdout ?? ""}\n${result.stderr ?? ""}`,
  };
}

test(
  "failing spec prints assertion file:line, trace path, and screenshot path locally by default",
  {
    timeout: 60_000,
  },
  () => {
    const specLines = [
      'import { expect, test } from "@playwright/test";',
      "",
      'test("minimal failing assertion", async ({ page }) => {',
      '  await page.setContent("<main><h1>Sigo failure probe</h1></main>");',
      '  await expect(page.locator("h1")).toHaveText("Expected mismatch", { timeout: 500 });',
      "});",
      "",
    ];
    const expectedAssertionLine = 5;
    const { dir, configPath } = createTempSuite(specLines.join("\n"));
    try {
      const run = runPlaywright(["--config", configPath, "--project=web"]);
      assert.notEqual(run.status, 0, `expected failing spec to exit non-zero:\n${run.output}`);

      assert.match(
        run.output,
        new RegExp(`assertion:.*always-fail\\.spec\\.ts:${expectedAssertionLine}\\b`),
        `expected failing assertion line in output:\n${run.output}`,
      );

      const traceMatch = run.output.match(/trace:\s*(\S+trace\.zip)/);
      assert.ok(traceMatch?.[1], `expected trace path in output:\n${run.output}`);
      const tracePath = resolve(REPO_ROOT, traceMatch[1]);
      assert.ok(existsSync(tracePath), `expected trace file to exist at ${tracePath}`);

      const screenshotMatch = run.output.match(/screenshot:\s*(\S+\.png)/);
      assert.ok(screenshotMatch?.[1], `expected screenshot path in output:\n${run.output}`);
      const screenshotPath = resolve(REPO_ROOT, screenshotMatch[1]);
      assert.ok(
        existsSync(screenshotPath),
        `expected screenshot file to exist at ${screenshotPath}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "SIGO_TEST_TRACE=off disables trace retention while preserving screenshot evidence",
  {
    timeout: 60_000,
  },
  () => {
    const { dir, configPath } = createTempSuite(
      [
        'import { expect, test } from "@playwright/test";',
        'test("trace override probe", async ({ page }) => {',
        '  await page.setContent("<p>hello</p>");',
        "  expect(1).toBe(2);",
        "});",
        "",
      ].join("\n"),
    );
    try {
      const run = runPlaywright(["--config", configPath, "--project=web"], {
        SIGO_TEST_TRACE: "off",
      });
      assert.notEqual(run.status, 0);
      assert.doesNotMatch(
        run.output,
        /trace:\s*\S+trace\.zip/,
        `expected no trace path when SIGO_TEST_TRACE=off:\n${run.output}`,
      );
      assert.match(run.output, /screenshot:\s*\S+\.png/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "SIGO_CHECK_PLAYWRIGHT_REPORT keeps JSON report compatible with summarizePlaywright",
  {
    timeout: 30_000,
  },
  () => {
    const { dir, configPath } = createTempSuite(
      [
        'import { expect, test } from "@playwright/test";',
        'test("json report probe", () => {',
        '  expect("actual").toBe("expected");',
        "});",
        "",
      ].join("\n"),
    );
    const reportFile = join(dir, "playwright.json");
    try {
      const run = runPlaywright(["--config", configPath, "--project=web"], {
        SIGO_CHECK_PLAYWRIGHT_REPORT: "1",
        PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile,
      });
      assert.notEqual(run.status, 0);
      assert.ok(existsSync(reportFile), `expected JSON report at ${reportFile}`);
      const summary = summarizePlaywright(JSON.parse(readFileSync(reportFile, "utf8")));
      assert.equal(typeof summary.workers, "number");
      assert.match(run.output, /assertion:.*always-fail\.spec\.ts:3\b/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "CI=1 preserves pre-SIGO-558 behavior while local defaults enable failure evidence",
  {
    timeout: 60_000,
  },
  () => {
    const inspectConfig = (envOverrides = {}) => {
      const env = { ...process.env };
      delete env.CI;
      delete env.SIGO_TEST_TRACE;
      delete env.SIGO_CHECK_PLAYWRIGHT_REPORT;
      delete env.PLAYWRIGHT_JSON_OUTPUT_FILE;
      Object.assign(env, envOverrides);
      const result = spawnSync(
        process.execPath,
        [
          "-e",
          `import(${JSON.stringify(PLAYWRIGHT_CONFIG)}).then((mod) => console.log(JSON.stringify({ reporter: mod.default.reporter, screenshot: mod.default.use?.screenshot, trace: mod.default.use?.trace })));`,
        ],
        { cwd: REPO_ROOT, env, encoding: "utf8" },
      );
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    };

    const localConfig = inspectConfig();
    assert.equal(localConfig.trace, "retain-on-failure");
    assert.equal(localConfig.screenshot, "only-on-failure");
    assert.ok(
      Array.isArray(localConfig.reporter) &&
        localConfig.reporter.some(
          (entry) =>
            Array.isArray(entry) && String(entry[0]).endsWith("failure-evidence-reporter.ts"),
        ),
      `expected local reporter to include failure-evidence-reporter.ts: ${JSON.stringify(localConfig.reporter)}`,
    );

    const ciConfig = inspectConfig({ CI: "1" });
    assert.equal(ciConfig.trace, "retain-on-failure");
    assert.equal(ciConfig.screenshot, undefined);
    assert.equal(ciConfig.reporter, undefined);

    const ciCheckConfig = inspectConfig({ CI: "1", SIGO_CHECK_PLAYWRIGHT_REPORT: "1" });
    assert.equal(ciCheckConfig.trace, "retain-on-failure");
    assert.equal(ciCheckConfig.screenshot, undefined);
    assert.deepEqual(ciCheckConfig.reporter, [["list"], ["json"]]);

    const { dir, configPath } = createTempSuite(
      ['import { test } from "@playwright/test";', 'test("discovery probe", () => {});', ""].join(
        "\n",
      ),
    );
    try {
      const run = runPlaywright(["--config", configPath, "--list", "--reporter=json"], { CI: "1" });
      assert.equal(run.status, 0, `expected --list --reporter=json to succeed:\n${run.output}`);
      const parsed = JSON.parse(run.stdout);
      assert.ok(
        Array.isArray(parsed.suites),
        "expected suites array in Playwright JSON list output",
      );
      assert.deepEqual(parsed.config.reporter, [["json"]]);
      const webProject = parsed.config.filteredProjects.find((project) => project.name === "web");
      assert.equal(webProject?.use?.trace, "retain-on-failure");
      assert.equal(webProject?.use?.screenshot, undefined);

      const passRun = runPlaywright(["--config", configPath, "--project=web"]);
      assert.equal(passRun.status, 0);
      assert.doesNotMatch(passRun.output, /Failure evidence:/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
