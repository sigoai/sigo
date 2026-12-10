// Public quick quality-gate entrypoint (`pnpm check`), sharing the cross-worktree lock
// with `pnpm check:full`. Skips acquiring the lock when the outer full check already holds it.
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { checkLock, writeQuickRecord } from "./check.mjs";
import {
  emitDiagnosticResult,
  executeDiagnosticSteps,
  formatSuccessSummary,
} from "./diagnostic-runner.mjs";
import { workingTree } from "./git.mjs";
import { loadWorkspaceGraph } from "./workspace-graph.mjs";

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
    const rawResult = run(cwd);
    const finishedAt = now();
    const durationMs = finishedAt.getTime() - startedAt.getTime();
    const isStructured = typeof rawResult === "object" && rawResult !== null;
    const status = isStructured ? rawResult.status : rawResult;

    let treeDetail;
    if (tree !== null) {
      if (tryWorkingTree(cwd) !== tree) {
        process.stderr.write(
          "Working tree changed during pnpm check; skipping record. Confirm changes and re-run pnpm check.\n",
        );
      } else {
        writeQuickRecord(cwd, {
          tree,
          ok: status === 0,
          exitCode: status,
          startedAt: startedAt.toISOString(),
          finishedAt: finishedAt.toISOString(),
          durationMs,
        });
        treeDetail = `tree ${tree.slice(0, 10)}`;
      }
    }

    if (isStructured) {
      emitDiagnosticResult(rawResult, { name: "check", detail: treeDetail });
    } else if (status === 0) {
      process.stdout.write(formatSuccessSummary("check", durationMs, treeDetail));
    }
    return status;
  } finally {
    release();
  }
}

function runScript(cwd) {
  return executeDiagnosticSteps({
    name: "check",
    cwd,
    packageDirs: loadWorkspaceGraph(cwd).dirByName,
    steps: [
      {
        name: "check",
        command: "pnpm",
        args: ["run", "--silent", "check:run"],
        env: { SIGO_CHECK_RAW: "1" },
      },
    ],
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = runQuickCheck(process.cwd());
}
