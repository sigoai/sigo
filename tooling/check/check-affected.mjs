// Scoped quality gate (`pnpm check:affected`) using merge-base + working tree changes
// and workspace/turbo dependency graph resolution (SIGO-562).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path, { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  emitDiagnosticResult,
  executeDiagnosticSteps,
  formatSuccessSummary,
  resolveToolBin,
} from "./diagnostic-runner.mjs";
import { git } from "./git.mjs";
import {
  loadWorkspaceGraph,
  ownerPackageForFile,
  resolveAffectedPackages,
} from "./workspace-graph.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SIGO_DESIGN_CLI = join(REPO_ROOT, "tooling/design/src/cli.ts");
const LINTABLE_FILE = /\.[cm]?[jt]sx?$/;

const SHARED_CONFIG_INPUT =
  /^(?:package\.json|pnpm-(?:lock|workspace)\.yaml|turbo\.json|tsconfig\.json|vitest\.config\.ts|\.nvmrc|\.oxfmtrc\.json|\.oxlintrc\.json|patches\/|tooling\/typescript-config\/|tooling\/[^/]+\.mjs$|tooling\/state-test-setup\.ts$)/;

const ROOT_TOOLING_INPUT = /^tooling\/(?:(?:check|ticket|harness|tests)\/|[^/]+\.mjs$)/;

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

const MANIFEST_FILE = "docs/design/manifest.json";
const BOARD_LEAD_RULE = "design/board-lead";

const pairKey = (file, board) => `${file}\0${board}`;

function readManifestTargets(cwd) {
  const manifestPath = join(cwd, MANIFEST_FILE);
  if (!existsSync(manifestPath)) return [];
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    // An unreadable manifest is reported by design:check; the hint just stays silent.
    return [];
  }
  const entries = Array.isArray(manifest?.entries) ? manifest.entries : [];
  const targets = [];
  for (const entry of entries) {
    const component = entry?.target?.component;
    if (typeof entry?.board !== "string" || typeof component !== "string") continue;
    const file = component.split("#", 1)[0];
    const excepted = Array.isArray(entry.exceptions) && entry.exceptions.length > 0;
    if (file) targets.push({ file, board: entry.board, excepted });
  }
  return targets;
}

/**
 * Lists UI code files that are manifest implementation targets and changed without their
 * design board (`docs/design/<Board>.dc.html`) in the same change set. A file whose record for
 * that board registers an explicit exception is known to differ from the board and stays silent.
 * Non-blocking hint only.
 */
export function detectBoardLead(cwd, files) {
  const changed = new Set(files);
  const targets = readManifestTargets(cwd);
  const excepted = new Set(
    targets.filter((target) => target.excepted).map(({ file, board }) => pairKey(file, board)),
  );
  const seen = new Set();
  const hints = [];
  for (const { file, board } of targets) {
    const boardFile = `docs/design/${board}.dc.html`;
    if (!changed.has(file) || changed.has(boardFile)) continue;
    const key = pairKey(file, board);
    if (seen.has(key) || excepted.has(key)) continue;
    seen.add(key);
    hints.push({ file, board: boardFile });
  }
  return hints.sort((a, b) => a.file.localeCompare(b.file) || a.board.localeCompare(b.board));
}

function formatBoardLeadHints(hints) {
  return hints
    .map(
      ({ file, board }) =>
        `${file}:1 ${BOARD_LEAD_RULE} UI code changed without its design board ${board}; update the board first or register an explicit exception in ${MANIFEST_FILE} (hint, non-blocking)\n`,
    )
    .join("");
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

  const rootLintFiles = existingChangedFiles.filter((file) => {
    if (!LINTABLE_FILE.test(file)) return false;
    return ownerPackageForFile(file, graph) === null;
  });

  const design = detectDesignImpact(cwd, files);
  const boardLead = detectBoardLead(cwd, files);

  return {
    baseRef: resolvedRef,
    mergeBase,
    changedFiles: files,
    existingChangedFiles,
    allPackages,
    packages,
    packageDirs,
    rootTooling,
    rootLintFiles,
    design,
    boardLead,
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

export function buildAffectedSteps(cwd, plan) {
  const steps = [];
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
    }
  }

  // 5. Design check
  const designStep = buildDesignStep(cwd, plan.design, plan.graph);
  if (designStep) steps.push(designStep);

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
  if (plan.design.mode === "all") parts.push("design:all");
  else if (plan.design.mode === "boards") {
    parts.push(
      `${plan.design.boards.length} design board${plan.design.boards.length === 1 ? "" : "s"}`,
    );
  }
  return parts.length > 0 ? parts.join(", ") : `${plan.changedFiles.length} changed file(s)`;
}

export function runCheckAffected(argv = [], { cwd = process.cwd(), out, err } = {}) {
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
            design: plan.design,
            boardLead: plan.boardLead,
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
  if (hintText) (result.ok ? writeOut : writeErr)(hintText);
  return emitDiagnosticResult(result, {
    name: "check:affected",
    detail: summarizeScope(plan),
    out: writeOut,
    err: writeErr,
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = runCheckAffected(process.argv.slice(2));
}
