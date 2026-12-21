// Public CLI tests for unified diagnostic output across lint, types:check, and check (SIGO-562).
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, test } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const RUN_CHECK_CLI = join(REPO_ROOT, "tooling/check/run-check.mjs");
const QUICK_CHECK = join(REPO_ROOT, "tooling/check/quick-check.mjs");

const tempDirs = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createTempRepo(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sigo-diag-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Sigo Test"], { cwd: dir });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir });
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = join(dir, relPath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content);
  }
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: dir });
  return dir;
}

/** Runs `pnpm check` (quick-check) in `repo` with `steps` (source text evaluated with `cwd` in scope) instead of the real step list. */
function runQuickCheckWith(repo, stepsSource) {
  const quickCheck = pathToFileURL(QUICK_CHECK).href;
  const runCheck = pathToFileURL(RUN_CHECK_CLI).href;
  const script = `import { runQuickCheck, runSteps } from ${JSON.stringify(quickCheck)};
import { lintSteps } from ${JSON.stringify(runCheck)};
process.exitCode = runQuickCheck(process.cwd(), { run: (cwd) => runSteps(cwd, ${stepsSource}) });`;
  return spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: repo,
    encoding: "utf8",
  });
}

const nodeStep = (code) =>
  JSON.stringify([{ name: "check", command: process.execPath, args: ["-e", code] }]);

function nonEmptyLines(text) {
  return text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
}

function extractLogPath(output) {
  const match = /^Log:\s+(.+)$/m.exec(output);
  return match?.[1]?.trim() ?? null;
}

test("lint prints only one summary line on success", () => {
  const repo = createTempRepo({
    "package.json": JSON.stringify({ name: "tmp-lint", type: "module" }),
    "src/good.ts": "export const answer = 42;\n",
  });

  const result = spawnSync(process.execPath, [RUN_CHECK_CLI, "lint"], {
    cwd: repo,
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const lines = nonEmptyLines(result.stdout);
  assert.equal(lines.length, 1, `Expected 1 line, got:\n${result.stdout}`);
  assert.match(lines[0], /^lint:\s+ok\b/);
});

test("lint prints file:line rule message diagnostics, summary line, and existing log path on failure", () => {
  const repo = createTempRepo({
    "package.json": JSON.stringify({ name: "tmp-lint", type: "module" }),
    ".oxlintrc.json": JSON.stringify({ categories: { correctness: "error" } }),
    "src/bad.ts": "const unusedValue = 1;\nexport const ok = 2;\n",
  });

  const result = spawnSync(process.execPath, [RUN_CHECK_CLI, "lint"], {
    cwd: repo,
    encoding: "utf8",
  });

  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  const lines = nonEmptyLines(result.stderr);
  assert.ok(lines.length >= 3, `Expected diagnostics + summary + log, got:\n${result.stderr}`);
  assert.match(lines[0], /^src\/bad\.ts:1\s+\S+\s+.+/);
  assert.match(lines.at(-2), /^lint:\s+failed\b/);
  const logPath = extractLogPath(result.stderr);
  assert.ok(logPath, `Missing log path in:\n${result.stderr}`);
  assert.equal(existsSync(logPath), true, `Log path should exist: ${logPath}`);
  assert.match(readFileSync(logPath, "utf8"), /unusedValue/);
});

test("types:check prints only one summary line on success", () => {
  const repo = createTempRepo({
    "package.json": JSON.stringify({ name: "tmp-types", type: "module" }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: { strict: true, noEmit: true },
      include: ["src"],
    }),
    "src/good.ts": "export const value: number = 123;\n",
  });

  const result = spawnSync(process.execPath, [RUN_CHECK_CLI, "types:check"], {
    cwd: repo,
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const lines = nonEmptyLines(result.stdout);
  assert.equal(lines.length, 1, `Expected 1 line, got:\n${result.stdout}`);
  assert.match(lines[0], /^types:check:\s+ok\b/);
});

test("types:check prints file:line TS diagnostic, summary line, and existing log path on failure", () => {
  const repo = createTempRepo({
    "package.json": JSON.stringify({ name: "tmp-types", type: "module" }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: { strict: true, noEmit: true },
      include: ["src"],
    }),
    "src/broken.ts": 'export const value: number = "not-a-number";\n',
  });

  const result = spawnSync(process.execPath, [RUN_CHECK_CLI, "types:check"], {
    cwd: repo,
    encoding: "utf8",
  });

  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  const lines = nonEmptyLines(result.stderr);
  assert.ok(lines.length >= 3, `Expected diagnostics + summary + log, got:\n${result.stderr}`);
  assert.match(lines[0], /^src\/broken\.ts:1\s+TS2322\s+.+/);
  assert.match(lines.at(-2), /^types:check:\s+failed\b/);
  const logPath = extractLogPath(result.stderr);
  assert.ok(logPath, `Missing log path in:\n${result.stderr}`);
  assert.equal(existsSync(logPath), true, `Log path should exist: ${logPath}`);
  assert.match(readFileSync(logPath, "utf8"), /TS2322/);
});

test("check prints only one summary line on success even when a step is noisy", () => {
  const repo = createTempRepo({
    "package.json": JSON.stringify({ name: "tmp-check", type: "module" }),
  });

  const result = runQuickCheckWith(
    repo,
    nodeStep(
      "console.log('noisy build step 1\\nnoisy build step 2'); console.error('noisy stderr')",
    ),
  );

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  const lines = nonEmptyLines(result.stdout);
  assert.equal(lines.length, 1, `Expected 1 line, got:\n${result.stdout}`);
  assert.match(lines[0], /^check:\s+ok\b/);
  assert.doesNotMatch(result.stdout, /noisy build step/);
});

test("check prints diagnostics, summary line, and existing log path on failure", () => {
  const repo = createTempRepo({
    "package.json": JSON.stringify({ name: "tmp-check", type: "module" }),
  });

  const result = runQuickCheckWith(
    repo,
    nodeStep("console.log('src/fail.ts(7,3): error TS2345: Bad arg.'); process.exit(1)"),
  );

  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  const lines = nonEmptyLines(result.stderr);
  assert.ok(lines.length >= 3, `Expected diagnostics + summary + log, got:\n${result.stderr}`);
  assert.match(lines[0], /^src\/fail\.ts:7\s+TS2345\s+Bad arg\./);
  assert.match(lines.at(-2), /^check:\s+failed\b/);
  const logPath = extractLogPath(result.stderr);
  assert.ok(logPath, `Missing log path in:\n${result.stderr}`);
  assert.equal(existsSync(logPath), true, `Log path should exist: ${logPath}`);
  assert.match(readFileSync(logPath, "utf8"), /TS2345/);
});

test("check fallback surfaces late unstructured failure lines instead of earlier passing output", () => {
  const stepScript = [
    "console.log('Checking formatting...');",
    "console.log('All matched files use Prettier code style!');",
    "console.log('Finished in 0.4s on 120 files using 4 threads.');",
    "console.log('Found 0 warnings and 0 errors.');",
    "console.log('Tasks:    12 successful, 12 total');",
    "console.log('Turbo test coverage: 12/12 packages covered');",
    "for (let i = 1; i <= 12; i += 1) console.log(`early passing informational step ${i}`);",
    "console.error('db:check failed: migration 0042_missing.sql is out of sync');",
    "console.error('Run pnpm --filter @sigo/server db:generate to update schema');",
    "process.exit(1);",
  ].join(" ");
  const repo = createTempRepo({
    "package.json": JSON.stringify({ name: "tmp-check-fallback", type: "module" }),
  });

  const result = runQuickCheckWith(repo, nodeStep(stepScript));

  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  assert.match(
    result.stderr,
    /db:check failed: migration 0042_missing\.sql is out of sync/,
    `Expected late failure line in stderr:\n${result.stderr}`,
  );
  assert.match(
    result.stderr,
    /Run pnpm --filter @sigo\/server db:generate to update schema/,
    `Expected second late failure line in stderr:\n${result.stderr}`,
  );
  assert.doesNotMatch(result.stderr, /All matched files use/);
  assert.doesNotMatch(result.stderr, /Turbo test coverage:/);
  assert.doesNotMatch(result.stderr, /early passing informational step 1\b/);
  assert.match(result.stderr, /^check:\s+failed\b/m);
});

test("check failing on an oxlint violation in its lint step extracts file:line rule message", () => {
  const repo = createTempRepo({
    "package.json": JSON.stringify({ name: "tmp-check-oxlint", type: "module" }),
    ".oxlintrc.json": JSON.stringify({ categories: { correctness: "error" } }),
    "src/lint-fail.ts": "const unusedCheckVar = 1;\nexport const ok = 2;\n",
  });

  const result = runQuickCheckWith(repo, "lintSteps(cwd)");

  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  const lines = nonEmptyLines(result.stderr);
  assert.ok(lines.length >= 3, `Expected diagnostics + summary + log, got:\n${result.stderr}`);
  assert.match(lines[0], /^src\/lint-fail\.ts:1\s+\S+\s+.+/);
  assert.match(lines.at(-2), /^check:\s+failed\b/);
  const logPath = extractLogPath(result.stderr);
  assert.ok(logPath, `Missing log path in:\n${result.stderr}`);
  assert.equal(existsSync(logPath), true);
});
