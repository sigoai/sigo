// Scoped quality gate (`pnpm check:affected`) using merge-base + working tree changes
// and workspace/turbo dependency graph resolution (SIGO-562).
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path, { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  designReport,
  detectBoardLead,
  detectConformanceBoards,
  formatBoardLeadHints,
} from "./design-affected.mjs";
import {
  emitDiagnosticResult,
  executeDiagnosticSteps,
  formatSuccessSummary,
  resolveToolBin,
} from "./diagnostic-runner.mjs";
import { git } from "./git.mjs";
import { quickCheckSteps, RUST_CHECK_NOTICES } from "./quick-check.mjs";
import { rustAffected, WASM_RENDERER_CRATE } from "./rust-affected.mjs";
import {
  loadWorkspaceGraph,
  ownerPackageForFile,
  resolveAffectedPackages,
} from "./workspace-graph.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SIGO_DESIGN_CLI = join(REPO_ROOT, "tooling/design/src/cli.ts");
const RUST_CHECK = fileURLToPath(new URL("rust-check.mjs", import.meta.url));
const LINTABLE_FILE = /\.[cm]?[jt]sx?$/;

const SHARED_CONFIG_INPUT =
  /^(?:package\.json|pnpm-(?:lock|workspace)\.yaml|turbo\.json|tsconfig\.json|vitest\.config\.ts|\.nvmrc|\.oxfmtrc\.json|\.oxlintrc\.json|patches\/|tooling\/typescript-config\/|tooling\/[^/]+\.mjs$|tooling\/state-test-setup\.ts$)/;

const ROOT_TOOLING_INPUT = /^tooling\/(?:(?:check|ticket|harness|tests)\/|[^/]+\.mjs$)/;
const DOCS_INPUT = /^(?:docs\/.*\.md|[^/]+\.md)$/;

const DESIGN_BOARD_FILE = /^docs\/design\/([^/]+)\.dc\.html$/;
const DESIGN_SPEC_FILE = /^docs\/design\/export\/([^/]+)\.spec\.md$/;
const DESIGN_GLOBAL_INPUT =
  /^(?:docs\/design\/(?:manifest\.json|conformance-results\.json|canvas\.json|README\.md|sigo-[^/]+\.css|[^/]+\.baseline\.json|canvas-[^/]+\.json)|docs\/design-system\/components\/|packages\/design-tokens\/|tooling\/design\/)|^apps\/[^/]+\/src\/.*\.spec\.md$/;

function tryGit(cwd, args) {
  try {
    return git(cwd, args);
  } catch {
    // Caller falls back when refs or history are unavailable.
    return null;
  }
}

export function resolveMergeBase(cwd, baseRef) {
  const candidates = baseRef ? [baseRef] : ["main", "origin/main"];
  for (const ref of candidates) {
    const resolved = tryGit(cwd, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
    if (!resolved) continue;
    const base = tryGit(cwd, ["merge-base", resolved, "HEAD"]);
    if (base) return { baseRef: ref, mergeBase: base };
  }
  return { baseRef: baseRef ?? "main", mergeBase: null };
}

export function changedFilesSinceBase(cwd, baseRef) {
  const { baseRef: resolvedRef, mergeBase } = resolveMergeBase(cwd, baseRef);
  const changed = new Set();

  const collectNullSeparated = (output) => {
    if (!output) return;
    for (const entry of output.split("\0")) {
      if (entry) changed.add(entry.replaceAll("\\", "/"));
    }
  };

  if (mergeBase) {
    collectNullSeparated(
      tryGit(cwd, ["diff", "--name-only", "--no-renames", "-z", mergeBase, "--"]),
    );
  } else if (tryGit(cwd, ["rev-parse", "--verify", "HEAD"])) {
    collectNullSeparated(tryGit(cwd, ["diff", "--name-only", "--no-renames", "-z", "HEAD", "--"]));
  } else {
    collectNullSeparated(
      tryGit(cwd, ["diff", "--cached", "--name-only", "--no-renames", "-z", "--"]),
    );
    collectNullSeparated(tryGit(cwd, ["diff", "--name-only", "--no-renames", "-z", "--"]));
  }

  collectNullSeparated(tryGit(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]));

  return {
    baseRef: resolvedRef,
    mergeBase,
    files: [...changed].sort((a, b) => a.localeCompare(b)),
  };
}

function expandImportingBoards(cwd, initialBoards) {
  const designDir = join(cwd, "docs/design");
  if (!existsSync(designDir)) return [...initialBoards].sort((a, b) => a.localeCompare(b));

  const importersByBoard = new Map();
  for (const entry of readdirSync(designDir)) {
    if (!entry.endsWith(".dc.html")) continue;
    const boardName = entry.slice(0, -".dc.html".length);
    const content = readFileSync(join(designDir, entry), "utf8");
    const matches = content.matchAll(/<dc-import\b[^>]*\bname=["']([^"']+)["']/g);
    for (const match of matches) {
      const target = match[1];
      if (!importersByBoard.has(target)) importersByBoard.set(target, new Set());
      importersByBoard.get(target).add(boardName);
    }
  }

  const expanded = new Set(initialBoards);
  const queue = [...initialBoards];
  while (queue.length > 0) {
    const current = queue.pop();
    for (const importer of importersByBoard.get(current) ?? []) {
      if (!expanded.has(importer)) {
        expanded.add(importer);
        queue.push(importer);
      }
    }
  }
  return [...expanded].sort((a, b) => a.localeCompare(b));
}

export function detectDesignImpact(cwd, files) {
  const boards = new Set();
  let checkAll = false;

  for (const file of files) {
    const boardMatch = DESIGN_BOARD_FILE.exec(file) ?? DESIGN_SPEC_FILE.exec(file);
    if (boardMatch) {
      const boardName = boardMatch[1];
      if (existsSync(join(cwd, "docs/design", `${boardName}.dc.html`))) {
        boards.add(boardName);
      } else {
        checkAll = true;
      }
      continue;
    }
    if (DESIGN_GLOBAL_INPUT.test(file)) {
      checkAll = true;
    }
  }

  if (checkAll) return { mode: "all", boards: [] };
  if (boards.size === 0) return { mode: "none", boards: [] };
  return { mode: "boards", boards: expandImportingBoards(cwd, boards) };
}

function detectRustImpact(cwd, files) {
  try {
    return rustAffected({ cwd, files });
  } catch {
    // The full Rust gate reports the missing cargo or broken manifest with its remedy.
    return { all: true, crates: [], reasons: {} };
  }
}

function probeCargoNextest(cwd) {
  try {
    execFileSync("cargo", ["nextest", "--version"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

// Plans produced by CI (`scope` shape) schedule cargo steps directly.
function buildRustSteps(cwd, rust, { hasNextest } = {}) {
  if (!rust || rust.scope === "none") return [];
  if (rust.scope === "all") {
    return [{ name: "rust:check", command: "pnpm", args: ["run", "--silent", "rust:check"] }];
  }
  if (rust.crates.length === 0) return [];

  const packageArgs = rust.crates.flatMap((crate) => ["-p", crate]);
  const steps = [
    { name: "rust:fmt", command: "cargo", args: ["fmt", "--all", "--check"] },
    {
      name: "rust:clippy",
      command: "cargo",
      args: ["clippy", "--locked", ...packageArgs, "--all-targets", "--", "-D", "warnings"],
    },
  ];
  const useNextest = hasNextest ?? probeCargoNextest(cwd);
  if (useNextest) {
    steps.push({
      name: "rust:nextest",
      command: "cargo",
      args: ["nextest", "run", "--locked", ...packageArgs],
    });
    steps.push({
      name: "rust:doctest",
      command: "cargo",
      args: ["test", "--doc", "--locked", ...packageArgs],
    });
  } else {
    steps.push({
      name: "rust:test",
      command: "cargo",
      args: ["test", "--locked", ...packageArgs],
    });
  }
  if (rust.includesWasmRenderer) {
    steps.push({
      name: "rust:clippy:wasm",
      command: "cargo",
      args: [
        "clippy",
        "--locked",
        "-p",
        WASM_RENDERER_CRATE,
        "--target",
        "wasm32-unknown-unknown",
        "--",
        "-D",
        "warnings",
      ],
    });
  }
  return steps;
}

export function planAffected({ cwd = process.cwd(), baseRef } = {}) {
  const { baseRef: resolvedRef, mergeBase, files } = changedFilesSinceBase(cwd, baseRef);
  const graph = loadWorkspaceGraph(cwd, mergeBase);
  const existingChangedFiles = files.filter((file) => existsSync(join(cwd, file)));

  const allPackages = files.some((file) => SHARED_CONFIG_INPUT.test(file));
  const { affected } = resolveAffectedPackages(files, graph);
  const packages = allPackages
    ? [...graph.dirByName.keys()].sort((a, b) => a.localeCompare(b))
    : affected;
  const packageDirs = packages
    .map((name) => graph.dirByName.get(name))
    .filter((dir) => typeof dir === "string");

  const rootDepAffected = packages.some((name) => graph.rootWorkspaceDeps.has(name));
  const rootTooling =
    allPackages || rootDepAffected || files.some((file) => ROOT_TOOLING_INPUT.test(file));
  const docsCheck = !allPackages && !rootTooling && files.some((file) => DOCS_INPUT.test(file));

  const rootLintFiles = existingChangedFiles.filter((file) => {
    if (!LINTABLE_FILE.test(file)) return false;
    return ownerPackageForFile(file, graph) === null;
  });

  const design = detectDesignImpact(cwd, files);
  const boardLead = detectBoardLead(cwd, files);
  const conformance = { boards: detectConformanceBoards(cwd, files, design) };
  const rust = detectRustImpact(cwd, files);

  return {
    baseRef: resolvedRef,
    mergeBase,
    changedFiles: files,
    existingChangedFiles,
    allPackages,
    packages,
    packageDirs,
    rootTooling,
    docsCheck,
    rootLintFiles,
    design,
    boardLead,
    conformance,
    rust,
    graph,
  };
}

function buildPackageTaskSteps(cwd, taskName, packages, graph, { env } = {}) {
  const eligible = packages.filter((name) => Boolean(graph.scriptsByName.get(name)?.[taskName]));
  if (eligible.length === 0) return [];

  const hasTurbo = existsSync(join(cwd, "turbo.json")) && existsSync(join(cwd, "pnpm-lock.yaml"));
  if (hasTurbo) {
    return [
      {
        name: taskName,
        command: resolveToolBin(cwd, "turbo"),
        args: ["run", taskName, ...eligible.map((name) => `--filter=${name}`)],
        ...(env ? { env } : {}),
      },
    ];
  }

  const steps = [];
  for (const name of eligible) {
    const step = {
      name: `${name}:${taskName}`,
      command: "pnpm",
      args: ["--filter", name, "run", "--silent", taskName],
    };
    if (env) step.env = env;
    steps.push(step);
  }
  return steps;
}

function buildDesignStep(cwd, design, graph) {
  if (design.mode === "none") return null;
  const boardArgs = design.mode === "boards" ? design.boards : [];
  const localCli = join(cwd, "tooling/design/src/cli.ts");
  if (existsSync(localCli)) {
    return {
      name: "design:check",
      command: process.execPath,
      args: [localCli, "check", ...boardArgs],
    };
  }
  if (graph.rootScripts["design:check"]) {
    return {
      name: "design:check",
      command: "pnpm",
      args: [
        "run",
        "--silent",
        "design:check",
        ...(boardArgs.length > 0 ? ["--", ...boardArgs] : []),
      ],
    };
  }
  return {
    name: "design:check",
    command: process.execPath,
    args: [SIGO_DESIGN_CLI, "check", "--root", cwd, ...boardArgs],
  };
}

/**
 * Quick-gate steps that run unchanged when their inputs changed (see `quickCheckSteps`). Steps listed
 * before the first scoped step (proto generation) run first; the rest run after the scoped checks.
 */
export function gateStepsForChanges(cwd, plan) {
  const all = quickCheckSteps(cwd);
  const firstScoped = all.findIndex((step) => step.affected === "scoped");
  const available = ({ script, packageScript, requires }) => {
    if (script) return Boolean(plan.graph.rootScripts?.[script]);
    if (packageScript) {
      const [name, task] = packageScript;
      return Boolean(plan.graph.scriptsByName.get(name)?.[task]);
    }
    return !requires || existsSync(join(cwd, requires));
  };
  const before = [];
  const after = [];
  all.forEach((entry, index) => {
    const { affected, unit: _unit, quick: _quick, ...rest } = entry;
    const { script: _script, packageScript: _packageScript, requires: _requires, ...step } = rest;
    if (!(affected instanceof RegExp) || !available(entry)) return;
    if (!plan.allPackages && !plan.changedFiles.some((file) => affected.test(file))) return;
    (index < firstScoped ? before : after).push(step);
  });
  return { before, after };
}

export function buildAffectedSteps(cwd, plan, { hasNextest } = {}) {
  const gate = gateStepsForChanges(cwd, plan);
  const steps = [...gate.before];
  const oxfmtBin = resolveToolBin(cwd, "oxfmt");
  const oxlintBin = resolveToolBin(cwd, "oxlint");
  const tscBin = resolveToolBin(cwd, "tsc");

  // 1. Format check
  if (plan.allPackages) {
    steps.push({ name: "format", command: oxfmtBin, args: ["--check"] });
  } else if (plan.existingChangedFiles.length > 0) {
    steps.push({
      name: "format",
      command: oxfmtBin,
      args: ["--check", "--no-error-on-unmatched-pattern", ...plan.existingChangedFiles],
    });
  }

  // 2. Lint
  if (plan.allPackages) {
    steps.push({ name: "lint", command: oxlintBin, args: ["--format", "unix"] });
  } else {
    const lintTargets = [
      ...plan.packageDirs.filter((dir) => existsSync(join(cwd, dir))),
      ...plan.rootLintFiles,
    ];
    if (lintTargets.length > 0) {
      steps.push({
        name: "lint",
        command: oxlintBin,
        args: ["--format", "unix", "--no-error-on-unmatched-pattern", ...lintTargets],
      });
    }
  }

  // 3. Type checks
  if ((plan.allPackages || plan.rootTooling) && existsSync(join(cwd, "tsconfig.json"))) {
    steps.push({ name: "tsc", command: tscBin, args: ["--noEmit"] });
  }
  steps.push(...buildPackageTaskSteps(cwd, "types:check", plan.packages, plan.graph));

  // 4. Unit tests
  const testEnv = {
    VITE_SIGO_TEST_HOOKS: "1",
    VITEST_MAX_WORKERS: process.env.VITEST_MAX_WORKERS || "2",
  };
  if (plan.allPackages && existsSync(join(cwd, "tooling/check/run-unit-tests.mjs"))) {
    steps.push({
      name: "test",
      command: process.execPath,
      args: [join(cwd, "tooling/check/run-unit-tests.mjs")],
      env: testEnv,
    });
  } else {
    steps.push(...buildPackageTaskSteps(cwd, "test", plan.packages, plan.graph, { env: testEnv }));
    if (plan.rootTooling && plan.graph.rootScripts["test:tooling"]) {
      steps.push({
        name: "test:tooling",
        command: resolveToolBin(cwd, "vitest"),
        args: ["run", "--project", "tooling"],
        env: testEnv,
      });
    } else if (plan.docsCheck && existsSync(join(cwd, "tooling/tests/docs.test.mjs"))) {
      steps.push({
        name: "test:docs",
        command: resolveToolBin(cwd, "vitest"),
        args: ["run", "--project", "tooling", "tooling/tests/docs.test.mjs"],
        env: testEnv,
      });
    }
  }

  // 5. Design check
  const designStep = buildDesignStep(cwd, plan.design, plan.graph);
  if (designStep) steps.push(designStep);

  // 6. Rust checks
  if (plan.rust?.scope !== undefined) {
    steps.push(...buildRustSteps(cwd, plan.rust, { hasNextest }));
  } else if (plan.rust?.all || plan.rust?.crates.length > 0) {
    steps.push({
      name: "rust:check",
      command: process.execPath,
      args: [
        RUST_CHECK,
        ...(plan.rust.all ? [] : plan.rust.crates.flatMap((name) => ["-p", name])),
      ],
      notices: RUST_CHECK_NOTICES,
    });
  }

  // 7. Unscoped quick-gate steps whose inputs changed
  steps.push(...gate.after);

  return steps;
}

function parseArgs(argv) {
  let baseRef;
  let dryRun = false;
  let json = false;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--") continue;
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--base") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        return { error: "Usage: check:affected [--base <ref>] [--dry-run] [--json]" };
      }
      baseRef = value;
      index += 1;
    } else {
      return {
        error: `Unknown argument: ${arg}\nUsage: check:affected [--base <ref>] [--dry-run] [--json]`,
      };
    }
  }
  return { baseRef, dryRun, json };
}

function summarizeScope(plan) {
  const parts = [];
  if (plan.allPackages) {
    parts.push("all packages");
  } else if (plan.packages.length > 0) {
    parts.push(`${plan.packages.length} package${plan.packages.length === 1 ? "" : "s"}`);
  }
  if (plan.rootTooling && !plan.allPackages) parts.push("tooling");
  if (plan.docsCheck) parts.push("docs");
  if (plan.design.mode === "all") parts.push("design:all");
  else if (plan.design.mode === "boards") {
    parts.push(
      `${plan.design.boards.length} design board${plan.design.boards.length === 1 ? "" : "s"}`,
    );
  }
  if (plan.rust?.scope === "all" || plan.rust?.all) parts.push("all crates");
  else if (plan.rust?.crates.length > 0 && plan.rust?.scope !== "none") {
    parts.push(`${plan.rust.crates.length} crate${plan.rust.crates.length === 1 ? "" : "s"}`);
  }
  return parts.length > 0 ? parts.join(", ") : `${plan.changedFiles.length} changed file(s)`;
}

export async function runCheckAffected(argv = [], { cwd = process.cwd(), out, err } = {}) {
  const writeOut = out ?? ((text) => process.stdout.write(text));
  const writeErr = err ?? ((text) => process.stderr.write(text));
  const parsed = parseArgs(argv);
  if (parsed.error) {
    writeErr(`${parsed.error}\n`);
    return 2;
  }

  const plan = planAffected({ cwd, ...(parsed.baseRef ? { baseRef: parsed.baseRef } : {}) });
  const hintText = formatBoardLeadHints(plan.boardLead);
  if (parsed.dryRun) {
    if (parsed.json) {
      writeOut(
        `${JSON.stringify(
          {
            baseRef: plan.baseRef,
            mergeBase: plan.mergeBase,
            changedFiles: plan.changedFiles,
            allPackages: plan.allPackages,
            packages: plan.packages,
            packageDirs: plan.packageDirs,
            rootTooling: plan.rootTooling,
            docsCheck: plan.docsCheck,
            design: plan.design,
            boardLead: plan.boardLead,
            conformance: plan.conformance,
            rust: plan.rust,
          },
          null,
          2,
        )}\n`,
      );
    } else {
      writeOut(hintText);
      writeOut(formatSuccessSummary("check:affected", 0, `dry-run, ${summarizeScope(plan)}`));
    }
    return 0;
  }

  if (plan.changedFiles.length === 0) {
    writeOut(formatSuccessSummary("check:affected", 0, "no changed files"));
    return 0;
  }

  const steps = buildAffectedSteps(cwd, plan);
  if (steps.length === 0) {
    writeOut(hintText);
    writeOut(formatSuccessSummary("check:affected", 0, "no checks needed"));
    return 0;
  }

  const result = executeDiagnosticSteps({
    name: "check:affected",
    cwd,
    steps,
    packageDirs: plan.graph.dirByName,
  });
  const report = designReport(cwd, {
    boardLead: plan.boardLead,
    conformanceBoards: plan.conformance.boards,
    rootScripts: plan.graph.rootScripts,
    gatesPassed: result.ok,
  });
  for (const notice of result.notices) writeOut(`${notice}\n`);
  if (report) (result.ok ? writeOut : writeErr)(report);
  return emitDiagnosticResult(result, {
    name: "check:affected",
    detail: summarizeScope(plan),
    out: writeOut,
    err: writeErr,
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = await runCheckAffected(process.argv.slice(2));
}
