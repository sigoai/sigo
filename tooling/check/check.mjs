// Public quality-gate orchestration for `pnpm check:full` (the `pnpm check` steps, then Playwright)
// and shared lock/record helpers.
// Records are keyed by working-tree hash under `<git common dir>/sigo-check/` so worktrees share state:
// - <tree>.json: full quality gate (`pnpm check:full`, including Playwright)
// - quick-<tree>.json: quick gate (`pnpm check`, excluding Playwright)
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { commonDir, dirtyPaths, headTree, listPaths, workingTree } from "./git.mjs";
import { acquirePidLock } from "./pid-lock.mjs";
import { summarizePlaywright } from "./playwright-summary.mjs";
import { runQuickCheck } from "./quick-check.mjs";

export function recordPath(cwd, tree) {
  return join(commonDir(cwd), "sigo-check", `${tree}.json`);
}

export function quickRecordPath(cwd, tree) {
  return join(commonDir(cwd), "sigo-check", `quick-${tree}.json`);
}

export function readRecord(cwd, tree) {
  const file = recordPath(cwd, tree);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

export function readQuickRecord(cwd, tree) {
  const file = quickRecordPath(cwd, tree);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

function writeJsonRecord(file, record) {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

function writeRecord(cwd, record) {
  writeJsonRecord(recordPath(cwd, record.tree), record);
}

export function writeQuickRecord(cwd, record) {
  writeJsonRecord(quickRecordPath(cwd, record.tree), record);
}

/**
 * Runs the full quality gate under the shared lock and records the result by working-tree hash.
 * Skips recording and returns non-zero if the working tree drifted during execution.
 * @returns {number} exit code (1 on working-tree drift)
 */
export function runCheck(cwd, { run = defaultRun, now = () => new Date(), lock = checkLock } = {}) {
  const release = lock(cwd);
  try {
    const tree = workingTree(cwd);
    const startedAt = now();
    const result = run(cwd);
    const { status, playwright } = typeof result === "number" ? { status: result } : result;
    const finishedAt = now();
    if (workingTree(cwd) !== tree) {
      process.stderr.write(
        "✗ Working tree changed during pnpm check:full; skipping record. Confirm changes and re-run pnpm check:full.\n",
      );
      return status === 0 ? 1 : status;
    }
    writeRecord(cwd, {
      tree,
      ok: status === 0,
      exitCode: status,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - startedAt.getTime(),
      ...(playwright && { playwright }),
    });
    process.stderr.write(
      `${status === 0 ? "✓" : "✗"} pnpm check:full recorded tree ${tree.slice(0, 10)}\n`,
    );
    return status;
  } finally {
    release();
  }
}

/**
 * Serializes quality-gate runs across worktrees using `<git common dir>/sigo-check/run.lock`.
 * Stale locks whose holder PID has exited are reclaimed immediately.
 * @returns {() => void} release callback
 */
export function checkLock(cwd, { wait, alive, log = logWaiting } = {}) {
  const file = join(commonDir(cwd), "sigo-check", "run.lock");
  return acquirePidLock(file, {
    pollMs: 2000,
    ...(wait && { wait }),
    ...(alive && { alive }),
    log,
  });
}

function logWaiting(holder) {
  process.stderr.write(`… Another quality check is running (pid ${holder}); waiting in queue\n`);
}

/** Playwright stages after the quick gate; output streams live because these runs are long. */
function playwrightStatus(cwd, { report, galleryReport }) {
  const stages = [
    { script: "build:e2e" },
    { script: "test:e2e", env: { PLAYWRIGHT_JSON_OUTPUT_FILE: report } },
    { script: "test:gallery", env: { PLAYWRIGHT_JSON_OUTPUT_FILE: galleryReport } },
  ];
  for (const { script, env } of stages) {
    const { status } = spawnSync("pnpm", ["run", "--silent", script], {
      cwd,
      stdio: "inherit",
      env: { ...process.env, SIGO_CHECK_PLAYWRIGHT_REPORT: "1", ...env },
    });
    if (status !== 0) return status ?? 1;
  }
  return 0;
}

function defaultRun(cwd) {
  const quick = runQuickCheck(cwd, { held: true });
  if (quick !== 0) return { status: quick };
  const dir = mkdtempSync(join(tmpdir(), "sigo-check-"));
  const report = join(dir, "playwright.json");
  const galleryReport = join(dir, "gallery.json");
  try {
    const status = playwrightStatus(cwd, { report, galleryReport });
    if (!existsSync(report)) {
      if (status === 0)
        process.stderr.write("Full check passed, but no Playwright report was generated.\n");
      return { status: status ?? 1 };
    }
    try {
      const reports = [report, galleryReport]
        .filter((file) => existsSync(file))
        .map((file) => summarizePlaywright(JSON.parse(readFileSync(file, "utf8"))));
      return {
        status: status ?? 1,
        playwright: {
          workers: Math.max(...reports.map(({ workers }) => workers)),
          retries: Math.max(...reports.map(({ retries }) => retries)),
          flaky: reports.flatMap(({ flaky }) => flaky),
        },
      };
    } catch (error) {
      process.stderr.write(`Unable to read Playwright summary: ${error.message}\n`);
      return { status: status ?? 1 };
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function proofFor(cwd, ref, { read, label }) {
  if (ref === "HEAD") {
    const dirty = dirtyPaths(cwd);
    if (dirty.length > 0)
      return { ok: false, reason: `Working tree is dirty: ${listPaths(dirty)}` };
  }
  const tree = headTree(cwd, ref);
  const record = read(cwd, tree);
  if (!record) return { ok: false, reason: `Tree for ${ref} has not passed ${label}` };
  if (!record.ok)
    return {
      ok: false,
      reason: `${label} failed for ${ref} (exit code ${record.exitCode})`,
    };
  return { ok: true, record };
}

/**
 * Checks whether `ref` (default HEAD) has a passing full `pnpm check:full` record.
 * When checking HEAD, also requires a clean working tree.
 * @returns {{ok: true, record: object} | {ok: false, reason: string}}
 */
export function checkProof(cwd, ref = "HEAD") {
  return proofFor(cwd, ref, { read: readRecord, label: "pnpm check:full" });
}

/**
 * Checks whether `ref` (default HEAD) has a passing quick `pnpm check` record.
 * Kept strictly separate from full `check:full` proof.
 * @returns {{ok: true, record: object} | {ok: false, reason: string}}
 */
export function quickCheckProof(cwd, ref = "HEAD") {
  return proofFor(cwd, ref, { read: readQuickRecord, label: "pnpm check" });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = runCheck(process.cwd());
}
