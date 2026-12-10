import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { test } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PLAYWRIGHT_CONFIG = join(REPO_ROOT, "tooling/tests/playwright.config.ts");

function createTempSuite(specSource) {
  const dir = mkdtempSync(join(tmpdir(), "sigo-e2e-flaky-"));
  const specPath = join(dir, "sample.spec.ts");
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

function runFlakyCli(args, envOverrides = {}) {
  const result = spawnSync("pnpm", ["run", "--silent", "e2e:flaky", ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...envOverrides },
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
  "e2e:flaky summarizes pass/total per test, deduplicates failure reasons, and exits non-zero on failure",
  {
    timeout: 120_000,
  },
  () => {
    const { dir, configPath } = createTempSuite(
      [
        'import { readFileSync, writeFileSync } from "node:fs";',
        'import { expect, test } from "@playwright/test";',
        "",
        'const counterFile = process.env.FLAKY_COUNTER_FILE ?? "";',
        "function nextAttempt(): number {",
        "  let current = 0;",
        "  try {",
        '    current = Number.parseInt(readFileSync(counterFile, "utf8").trim(), 10) || 0;',
        "  } catch {",
        "    // Counter file starts empty on the first run.",
        "  }",
        "  const next = current + 1;",
        "  writeFileSync(counterFile, String(next));",
        "  return next;",
        "}",
        "",
        'test("always passes", () => {',
        "  expect(true).toBe(true);",
        "});",
        "",
        'test("intermittent failure", () => {',
        "  const attempt = nextAttempt();",
        '  if (attempt === 1 || attempt === 2) throw new Error("transient timeout");',
        '  if (attempt === 3) throw new Error("unexpected disconnect");',
        "  expect(attempt).toBe(4);",
        "});",
        "",
      ].join("\n"),
    );
    const counterFile = join(dir, "counter.txt");
    try {
      const run = runFlakyCli(
        ["sample.spec.ts", "--repeat", "4", "--config", configPath, "--project=web"],
        { FLAKY_COUNTER_FILE: counterFile },
      );
      assert.notEqual(run.status, 0, `expected non-zero exit when any run fails:\n${run.output}`);
      assert.match(run.output, /always passes:\s*4\/4 passed/);
      assert.match(run.output, /intermittent failure:\s*1\/4 passed/);

      const timeoutMatches = run.output.match(/transient timeout \(2x\)/g) ?? [];
      assert.equal(
        timeoutMatches.length,
        1,
        `expected deduplicated failure reason with (2x) count:\n${run.output}`,
      );
      const disconnectMatches = run.output.match(/unexpected disconnect \(1x\)/g) ?? [];
      assert.equal(
        disconnectMatches.length,
        1,
        `expected second distinct failure reason with (1x) count:\n${run.output}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "e2e:flaky defaults to 5 repeats and exits 0 when all runs pass",
  {
    timeout: 120_000,
  },
  () => {
    const { dir, configPath } = createTempSuite(
      [
        'import { readFileSync, writeFileSync } from "node:fs";',
        'import { expect, test } from "@playwright/test";',
        "",
        'const counterFile = process.env.FLAKY_COUNTER_FILE ?? "";',
        'test("stable pass", () => {',
        "  let current = 0;",
        "  try {",
        '    current = Number.parseInt(readFileSync(counterFile, "utf8").trim(), 10) || 0;',
        "  } catch {",
        "    // Counter file starts empty on the first run.",
        "  }",
        "  writeFileSync(counterFile, String(current + 1));",
        "  expect(current).toBeGreaterThanOrEqual(0);",
        "});",
        "",
      ].join("\n"),
    );
    const counterFile = join(dir, "counter.txt");
    try {
      const run = runFlakyCli(["sample.spec.ts", "--config", configPath, "--project=web"], {
        FLAKY_COUNTER_FILE: counterFile,
      });
      assert.equal(run.status, 0, `expected exit 0 when all 5 runs pass:\n${run.output}`);
      assert.match(run.output, /stable pass:\s*5\/5 passed/);
      assert.equal(readFileSync(counterFile, "utf8").trim(), "5");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "e2e:flaky rejects missing spec and invalid --repeat values",
  {
    timeout: 30_000,
  },
  () => {
    const missing = runFlakyCli([]);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /Usage:/i);

    const invalidRepeat = runFlakyCli(["sample.spec.ts", "--repeat", "0"]);
    assert.notEqual(invalidRepeat.status, 0);
    assert.match(invalidRepeat.stderr, /--repeat/i);
  },
);
