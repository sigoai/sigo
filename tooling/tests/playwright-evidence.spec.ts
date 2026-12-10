import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

// Browser-backed Playwright failure evidence checks (SIGO-558).
// Kept in the E2E suite where Chromium is installed rather than the Node-only tooling unit lane.
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PLAYWRIGHT_CONFIG = join(REPO_ROOT, "tooling/tests/playwright.config.ts");

function createTempSuite(specSource: string) {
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

function runPlaywright(args: readonly string[], envOverrides: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Clear outer Playwright runner and CI overrides while keeping PLAYWRIGHT_BROWSERS_PATH.
  delete env.CI;
  delete env.SIGO_TEST_TRACE;
  delete env.SIGO_CHECK_PLAYWRIGHT_REPORT;
  delete env.PLAYWRIGHT_JSON_OUTPUT_FILE;
  delete env.TEST_WORKER_INDEX;
  delete env.TEST_PARALLEL_INDEX;
  for (const key of Object.keys(env)) {
    if (key.startsWith("PW_")) delete env[key];
  }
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

test("failing spec prints assertion file:line, trace path, and screenshot path locally by default", () => {
  test.skip(
    Boolean(process.env.SIGO_TEST_HC),
    "Playwright failure-evidence check runs in the fixture E2E lane.",
  );
  test.setTimeout(60_000);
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
    expect(run.status, `expected failing spec to exit non-zero:\n${run.output}`).not.toBe(0);
    expect(run.output, `expected failing assertion line in output:\n${run.output}`).toMatch(
      new RegExp(`assertion:.*always-fail\\.spec\\.ts:${expectedAssertionLine}\\b`),
    );

    const traceMatch = /trace:\s*(\S+trace\.zip)/.exec(run.output);
    expect(traceMatch?.[1], `expected trace path in output:\n${run.output}`).toBeTruthy();
    const tracePath = resolve(REPO_ROOT, traceMatch?.[1] ?? "");
    expect(existsSync(tracePath), `expected trace file to exist at ${tracePath}`).toBe(true);

    const screenshotMatch = /screenshot:\s*(\S+\.png)/.exec(run.output);
    expect(screenshotMatch?.[1], `expected screenshot path in output:\n${run.output}`).toBeTruthy();
    const screenshotPath = resolve(REPO_ROOT, screenshotMatch?.[1] ?? "");
    expect(
      existsSync(screenshotPath),
      `expected screenshot file to exist at ${screenshotPath}`,
    ).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SIGO_TEST_TRACE=off disables trace retention while preserving screenshot evidence", () => {
  test.skip(
    Boolean(process.env.SIGO_TEST_HC),
    "Playwright failure-evidence check runs in the fixture E2E lane.",
  );
  test.setTimeout(60_000);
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
    expect(run.status).not.toBe(0);
    expect(
      run.output,
      `expected no trace path when SIGO_TEST_TRACE=off:\n${run.output}`,
    ).not.toMatch(/trace:\s*\S+trace\.zip/);
    expect(run.output).toMatch(/screenshot:\s*\S+\.png/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
