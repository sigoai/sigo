// `pnpm check:full`: the `pnpm check` steps, then Playwright, and the lock that both gates share.
import { spawnSync } from "node:child_process";
import path, { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { commonDir } from "./git.mjs";
import { acquirePidLock } from "./pid-lock.mjs";
import { runQuickCheck } from "./quick-check.mjs";

/** Playwright stages after the quick gate; output streams live because these runs are long. */
const PLAYWRIGHT_SCRIPTS = ["build:e2e", "test:e2e", "test:gallery"];

function runScript(cwd, script) {
  const { status } = spawnSync("pnpm", ["run", "--silent", script], { cwd, stdio: "inherit" });
  return status ?? 1;
}

/**
 * Runs the full quality gate under the shared lock and stops at the first stage that fails.
 * @returns {number} exit code
 */
export function runCheck(
  cwd,
  {
    lock = checkLock,
    quick = (dir) => runQuickCheck(dir, { held: true }),
    script = runScript,
  } = {},
) {
  const release = lock(cwd);
  try {
    let status = quick(cwd);
    for (const name of PLAYWRIGHT_SCRIPTS) {
      if (status !== 0) break;
      status = script(cwd, name);
    }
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

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = runCheck(process.cwd());
}
