// Public quick quality-gate entrypoint (`pnpm check`), sharing the cross-worktree lock
// with `pnpm check:full`. Skips acquiring the lock when the outer full check already holds it.
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { checkLock, writeQuickRecord } from "./check.mjs";
import { workingTree } from "./git.mjs";

function tryWorkingTree(cwd) {
  try {
    return workingTree(cwd);
  } catch {
    // Non-git directory or empty repo without HEAD: run checks without writing a record.
    return null;
  }
}

export function runQuickCheck(
  cwd,
  {
    held = process.env.SIGO_CHECK_LOCK_HELD === "1",
    lock = checkLock,
    run = runScript,
    now = () => new Date(),
  } = {},
) {
  const release = held ? () => {} : lock(cwd);
  try {
    const tree = held ? null : tryWorkingTree(cwd);
    const startedAt = now();
    const status = run(cwd);
    const finishedAt = now();
    if (tree !== null) {
      if (tryWorkingTree(cwd) !== tree) {
        process.stderr.write(
          "✗ Working tree changed during pnpm check; skipping record. Confirm changes and re-run pnpm check.\n",
        );
      } else {
        writeQuickRecord(cwd, {
          tree,
          ok: status === 0,
          exitCode: status,
          startedAt: startedAt.toISOString(),
          finishedAt: finishedAt.toISOString(),
          durationMs: finishedAt.getTime() - startedAt.getTime(),
        });
        process.stderr.write(
          `${status === 0 ? "✓" : "✗"} pnpm check recorded tree ${tree.slice(0, 10)}\n`,
        );
      }
    }
    return status;
  } finally {
    release();
  }
}

function runScript(cwd) {
  return spawnSync("pnpm", ["run", "--silent", "check:run"], { cwd, stdio: "inherit" }).status ?? 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = runQuickCheck(process.cwd());
}
