// Public quick quality-gate entrypoint (`pnpm check`) and owner of its ordered step list.
// `pnpm check:full` runs these steps before Playwright, `pnpm test:unit` runs the `unit` subset,
// and `pnpm check:affected` reuses the steps whose `affected` field names their inputs.
// Runs under the cross-worktree lock shared with `pnpm check:full` and records the result by tree hash.
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { checkLock, writeQuickRecord } from "./check.mjs";
import {
  emitDiagnosticResult,
  executeDiagnosticSteps,
  formatSuccessSummary,
  resolveToolBin,
} from "./diagnostic-runner.mjs";
import { workingTree } from "./git.mjs";
import { lintSteps, typesCheckSteps } from "./run-check.mjs";
import { loadWorkspaceGraph } from "./workspace-graph.mjs";

const RUST_CHECK = fileURLToPath(new URL("rust-check.mjs", import.meta.url));
const RUN_UNIT_TESTS = fileURLToPath(new URL("run-unit-tests.mjs", import.meta.url));

/** Notices from `rust-check.mjs` worth printing even when the step passes (skipped tools and install hints). */
export const RUST_CHECK_NOTICES = /^(?:\[(?:WARNING|SKIP)\]| {2}Install:) /;

const PROTO_INPUT =
  /^(?:proto\/|buf(?:\.gen(?:\.[^/]+)?)?\.yaml$|packages\/daemon-protocol\/scripts\/|crates\/sigo-protocol\/src\/lib\.rs$|contexts\/environment\/src\/protocol\.ts$)/;

/** Sources of the exported Workspace sync contract and its generated outputs. */
const SYNC_CONTRACT_INPUT =
  /^(?:contexts\/(?:workspaces|tasks|comments|documents|explainers)\/|apps\/server\/(?:scripts\/export-sync-contract|src\/workspace-sync-(?:contract|steps|step-v\d+))\.ts$|crates\/sigo-service-client\/src\/sync_contract\.rs$|tooling\/check\/sync-contract)/;

/** SQLite schema plans live in crate sources; the lock records their published migrations. */
const MIGRATION_LOCK_INPUT =
  /^(?:crates\/(?:[^/]+\/src\/|sigo-store\/migrations\.lock$)|tooling\/check\/migration-lock)/;

const script = (name) => ({ name, script: name, command: "pnpm", args: ["run", "--silent", name] });

/**
 * Ordered steps of `pnpm check`. Each step is a diagnostic-runner step plus:
 * - `unit`: part of `pnpm test:unit` (proto:gen is its prerequisite);
 * - `script` / `packageScript` / `requires`: what must exist for check-affected to schedule the step;
 * - `affected`: how `pnpm check:affected` treats the step:
 *   "scoped" means check-affected builds a narrower version from the changed packages or crates,
 *   a RegExp means the step runs unchanged when a changed path matches it (or shared config changed),
 *   null means check-affected skips it, with the reason next to the step.
 *
 * Not listed on purpose: `terms:check` and `post-cutover-guard` run inside the tooling Vitest project
 * against the real repository (`terminology.test.mjs`, `post-cutover-guard.test.mjs`), so the unit step
 * already covers them; `terms:check` stays affected-only below because affected runs tooling tests only
 * for tooling changes.
 */
export function quickCheckSteps(cwd) {
  return [
    { ...script("proto:gen"), unit: true, affected: PROTO_INPUT },
    { ...script("proto:lint"), affected: PROTO_INPUT },
    { ...script("proto:breaking"), affected: PROTO_INPUT },
    {
      name: "format",
      command: resolveToolBin(cwd, "oxfmt"),
      args: ["--check"],
      affected: "scoped",
    },
    {
      name: "ghostty:patches",
      command: process.execPath,
      args: ["tooling/ghostty/ghostty.ts", "--check-patches"],
      requires: "tooling/ghostty/ghostty.ts",
      affected: /^tooling\/ghostty\//,
    },
    ...[...lintSteps(cwd), ...typesCheckSteps(cwd)].map((step) =>
      Object.assign(step, { affected: "scoped" }),
    ),
    {
      name: "rust:check",
      command: process.execPath,
      args: [RUST_CHECK],
      notices: RUST_CHECK_NOTICES,
      affected: "scoped",
    },
    {
      // Linux-only clippy errors that the host passes cannot see (CI lints on Linux).
      name: "rust:linux",
      command: process.execPath,
      args: [RUST_CHECK, "--linux"],
      notices: RUST_CHECK_NOTICES,
      affected: "scoped",
    },
    { ...script("tokens:check"), unit: true, affected: /^packages\/design-tokens\// },
    {
      ...script("connectors:check"),
      unit: true,
      affected:
        /^(?:contexts\/connectors\/|crates\/sigo-connectors\/src\/catalog\/|tooling\/check\/connector-catalog)/,
    },
    { ...script("design:check"), unit: true, affected: "scoped" },
    {
      ...script("email:check"),
      unit: true,
      affected:
        /^(?:tooling\/email-templates\/|packages\/design-tokens\/|contexts\/notifications\/src\/email\/)/,
    },
    // Affected skips it: turbo `test` tasks already depend on the builds they need (`^build`).
    { ...script("static:build"), unit: true, affected: null },
    { ...script("db:check"), unit: true, affected: /^apps\/server\/(?:migrations\/|src\/db\/)/ },
    {
      ...script("check:sync-contract"),
      notices: /^\[sync-contract\] /,
      affected: SYNC_CONTRACT_INPUT,
    },
    { ...script("check:migration-lock"), affected: MIGRATION_LOCK_INPUT },
    // Affected-only: the quick gate covers it through the tooling Vitest project (see above).
    { ...script("terms:check"), quick: false, affected: /^apps\/server\/migrations\// },
    {
      name: "mobile:bundle:check",
      command: "pnpm",
      args: ["--filter", "@sigo/mobile", "run", "--silent", "bundle:check"],
      packageScript: ["@sigo/mobile", "bundle:check"],
      unit: true,
      affected: /^apps\/mobile\//,
    },
    {
      name: "test:unit",
      command: process.execPath,
      args: [RUN_UNIT_TESTS],
      unit: true,
      affected: "scoped",
    },
  ];
}

function tryWorkingTree(cwd) {
  try {
    return workingTree(cwd);
  } catch {
    // Non-git directory or empty repo without HEAD: run checks without writing a record.
    return null;
  }
}

/** Runs `steps` with captured diagnostics and returns the diagnostic-runner result. */
export function runSteps(cwd, steps, name = "check") {
  return executeDiagnosticSteps({
    name,
    cwd,
    packageDirs: loadWorkspaceGraph(cwd).dirByName,
    steps,
  });
}

/**
 * Runs the quick gate. `held` skips the lock and the quick record: `pnpm check:full` already holds
 * the lock and records the full result itself.
 */
export function runQuickCheck(
  cwd,
  {
    held = false,
    lock = checkLock,
    run = (dir) =>
      runSteps(
        dir,
        quickCheckSteps(dir).filter((step) => step.quick !== false),
      ),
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
      for (const notice of rawResult.notices ?? []) process.stdout.write(`${notice}\n`);
      emitDiagnosticResult(rawResult, { name: "check", detail: treeDetail });
    } else if (status === 0) {
      process.stdout.write(formatSuccessSummary("check", durationMs, treeDetail));
    }
    return status;
  } finally {
    release();
  }
}

/** `pnpm test:unit`: the unit subset without the lock or a record, as before it joined the step list. */
export function runUnitSteps(cwd) {
  const result = runSteps(
    cwd,
    quickCheckSteps(cwd).filter((step) => step.unit),
    "test:unit",
  );
  return emitDiagnosticResult(result, { name: "test:unit" });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [mode, ...rest] = process.argv.slice(2);
  if (rest.length > 0 || (mode !== undefined && mode !== "--unit")) {
    process.stderr.write("Usage: node tooling/check/quick-check.mjs [--unit]\n");
    process.exitCode = 2;
  } else {
    process.exitCode =
      mode === "--unit" ? runUnitSteps(process.cwd()) : runQuickCheck(process.cwd());
  }
}
