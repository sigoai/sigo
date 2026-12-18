// Single source of Rust inputs and affected crates (ADR-0080), shared by check-affected.mjs and
// verification-plan.mjs.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import path from "node:path";
import { dirname } from "node:path/posix";
import { fileURLToPath } from "node:url";

import { git } from "./git.mjs";

/** Global inputs that only configure the checks; they cannot change a compiled artifact. */
const GLOBAL_CHECK_INPUT =
  /^(?:(?:rustfmt|clippy|deny)\.toml$|\.config\/nextest\.toml$|tooling\/check\/rust-(?!.*\.test\.mjs$)[^/]+\.(?:mjs|json)$)/;
const GLOBAL_BUILD_INPUT = /^(?:Cargo\.(?:toml|lock)$|rust-toolchain\.toml$|\.cargo\/)/;

/** Files outside every crate that a build script or a test reads. */
const EXTERNAL_INPUTS = [
  { pattern: /^proto\//, crates: ["sigo-protocol", "sigo-rpc", "sigo-types"] },
  { pattern: /^herdr\.lock\.toml$/, crates: ["herdr-client"] },
  { pattern: /^tooling\/ghostty\//, crates: ["sigo-vt-sys"] },
  {
    pattern: /^packages\/golden-vectors\//,
    crates: ["herdr-client", "sigo-channel", "sigo-daemon", "sigo-inbox", "sigo-records"],
    testOnly: true,
  },
  {
    pattern: /^contexts\/conversations\/test\/fixtures\//,
    crates: ["sigo-conversations", "sigo-daemon"],
    testOnly: true,
  },
  { pattern: /^tooling\/tests\/cli-attach-pty\.py$/, crates: ["sigo"], testOnly: true },
];

const isGlobalInput = (file) => GLOBAL_CHECK_INPUT.test(file) || GLOBAL_BUILD_INPUT.test(file);
const externalInputs = (file) => EXTERNAL_INPUTS.filter(({ pattern }) => pattern.test(file));

/** True for a file outside the crates that other, non-Rust code may also read. */
export const isExternalRustInput = (file) => externalInputs(file).length > 0;

/** True for a Rust input that cannot change a compiled artifact, only the result of a check. */
export function isCheckOnlyRustInput(file) {
  const external = externalInputs(file);
  return (
    GLOBAL_CHECK_INPUT.test(file) ||
    (external.length > 0 && external.every(({ testOnly }) => testOnly))
  );
}

function ancestorIn(directories, file) {
  for (let dir = dirname(file); dir !== "."; dir = dirname(dir)) {
    if (directories.has(dir)) return dir;
  }
  return null;
}

/** Crate names by directory, and the direct dependents of each crate across all dependency kinds. */
function readCrateGraph(cwd) {
  let metadata;
  try {
    metadata = JSON.parse(
      execFileSync("cargo", ["metadata", "--no-deps", "--offline", "--format-version", "1"], {
        cwd,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
  } catch (error) {
    throw new Error(`cargo metadata failed: ${error.stderr?.trim() || error.message}`, {
      cause: error,
    });
  }
  const directory = (path) => relative(metadata.workspace_root, path).replaceAll("\\", "/");
  const nameByDir = new Map(
    metadata.packages.map((crate) => [dirname(directory(crate.manifest_path)), crate.name]),
  );
  const dependents = new Map([...nameByDir.values()].map((name) => [name, new Set()]));
  for (const crate of metadata.packages) {
    for (const { path } of crate.dependencies) {
      // A renamed dependency keeps its path, so match members by directory.
      const dependency = path && nameByDir.get(directory(path));
      if (dependency) dependents.get(dependency).add(crate.name);
    }
  }
  return { nameByDir, dependents };
}

function computeAffected({ files, manifests, readGraph }) {
  const crateDirs = new Set(
    [...manifests, ...files]
      .filter((file) => file.endsWith("/Cargo.toml"))
      .map((file) => dirname(file)),
  );
  const inputs = files.filter(
    (file) => isGlobalInput(file) || isExternalRustInput(file) || ancestorIn(crateDirs, file),
  );
  // Skip cargo when nothing can be affected, so other contributors do not need a Rust toolchain.
  if (inputs.length === 0 || !manifests.includes("Cargo.toml")) {
    return { all: false, crates: [], reasons: {} };
  }

  const { nameByDir, dependents } = readGraph();
  const names = [...dependents.keys()].sort((a, b) => a.localeCompare(b));
  const reasons = new Map(names.map((name) => [name, new Set()]));
  let all = false;
  for (const file of inputs) {
    const ownerDir = ancestorIn(nameByDir, file);
    const roots = [
      ...(ownerDir ? [nameByDir.get(ownerDir)] : []),
      ...externalInputs(file).flatMap(({ crates }) => crates),
    ];
    // An unowned file (a deleted crate) or a missing reader (a renamed crate) has an unknown reach.
    const global =
      isGlobalInput(file) || roots.length === 0 || roots.some((name) => !reasons.has(name));
    if (global) all = true;
    const reachable = new Set(global ? names : roots);
    for (const name of reachable) {
      reasons.get(name).add(file);
      for (const dependent of dependents.get(name)) reachable.add(dependent);
    }
  }
  const crates = names.filter((name) => reasons.get(name).size > 0);
  return {
    all,
    crates,
    reasons: Object.fromEntries(
      crates.map((name) => [name, [...reasons.get(name)].sort((a, b) => a.localeCompare(b))]),
    ),
  };
}

const nullSeparated = (output) => output.split("\0").filter(Boolean);

/**
 * Crates affected by `files` in the working tree: `all` is true when the scope is the whole
 * workspace, and `reasons` lists the files that affect each crate.
 */
export function rustAffected({ cwd, files }) {
  return computeAffected({
    files,
    manifests: nullSeparated(
      git(cwd, [
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "-z",
        "--",
        "Cargo.toml",
        "*/Cargo.toml",
      ]),
    ),
    readGraph: () => readCrateGraph(cwd),
  });
}

/** The same computation for the tree of `commit`, which does not have to be checked out. */
export function rustAffectedAt({ cwd, commit, files }) {
  return computeAffected({
    files,
    manifests: nullSeparated(git(cwd, ["ls-tree", "-r", "--name-only", "-z", commit])).filter(
      (file) => file === "Cargo.toml" || file.endsWith("/Cargo.toml"),
    ),
    readGraph: () => {
      const root = mkdtempSync(join(tmpdir(), "sigo-crate-graph-"));
      try {
        // Cargo discovers targets from source paths, so manifests alone are not enough.
        const archive = execFileSync(
          "git",
          ["archive", "--format=tar", commit, "--", ":(glob)**/Cargo.toml", ":(glob)**/*.rs"],
          { cwd, maxBuffer: 256 * 1024 * 1024 },
        );
        execFileSync("tar", ["-xf", "-"], { cwd: root, input: archive });
        return readCrateGraph(root);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  });
}

// ---------------------------------------------------------------------------
// CI pruning helpers (used by rust-check.mjs and check-affected.mjs).

const DEFAULT_WORKSPACE_ROOT = fileURLToPath(new URL("../..", import.meta.url));

export const WASM_RENDERER_CRATE = "sigo-terminal-renderer";

// Global inputs that affect compiled Rust binaries as well as workspace checks.
const RUST_BUILD_GLOBAL_INPUT_PATTERNS = [
  /^Cargo\.toml$/,
  /^Cargo\.lock$/,
  /^rust-toolchain\.toml$/,
  /^\.cargo\/config\.toml$/,
];

// Global inputs that affect workspace formatting, linting, dependency policy, or test execution.
const RUST_CHECK_GLOBAL_INPUT_PATTERNS = [
  /^rustfmt\.toml$/,
  /^clippy\.toml$/,
  /^deny\.toml$/,
  /^\.config\/nextest\.toml$/,
  /^tooling\/check\/rust-(?!.*\.test\.mjs$)[^/]+\.mjs$/,
];

export const RUST_GLOBAL_INPUT_PATTERNS = [
  ...RUST_BUILD_GLOBAL_INPUT_PATTERNS,
  ...RUST_CHECK_GLOBAL_INPUT_PATTERNS,
];

const RUST_WORKSPACE_CRATE_PATH = /^(?:crates|apps\/desktop\/ext)\//;
const NATIVE_CRATE_PATH = /^crates\//;
const CLIENT_ONLY_CRATE_PATH = /^crates\/(?:sigo-terminal-renderer|sigo-vt|sigo-vt-sys)\//;

// Non-crate repository files consumed by Rust build scripts or tests (order matters: specific
// golden-vector subdirectories precede the general vectors/ fallback).
export const RUST_EXTERNAL_INPUT_MAPPINGS = [
  {
    pattern: /^proto\//,
    crates: ["sigo-protocol", "sigo-rpc", "sigo-types"],
    affectsCliBinary: true,
  },
  {
    pattern: /^herdr\.lock\.toml$/,
    crates: ["herdr-client"],
    affectsCliBinary: true,
  },
  {
    pattern: /^tooling\/ghostty\//,
    crates: ["sigo-vt-sys"],
    affectsCliBinary: false,
  },
  {
    pattern: /^packages\/golden-vectors\/vectors\/layout\//,
    crates: ["herdr-client"],
    affectsCliBinary: false,
  },
  {
    pattern: /^packages\/golden-vectors\/vectors\/secure-channel\//,
    crates: ["sigo-channel"],
    affectsCliBinary: false,
  },
  {
    pattern: /^packages\/golden-vectors\/vectors\/terminal-(?:records|reference)\//,
    crates: ["sigo-records"],
    affectsCliBinary: false,
  },
  {
    pattern: /^packages\/golden-vectors\/vectors\/inbox\//,
    crates: ["sigo-daemon", "sigo-inbox"],
    affectsCliBinary: false,
  },
  {
    pattern: /^packages\/golden-vectors\/vectors\//,
    crates: ["herdr-client", "sigo-channel", "sigo-records", "sigo-daemon"],
    affectsCliBinary: false,
  },
  {
    pattern: /^contexts\/conversations\/test\/fixtures\//,
    crates: ["sigo-conversations", "sigo-daemon"],
    affectsCliBinary: true,
  },
  {
    pattern: /^tooling\/tests\/cli-attach-pty\.py$/,
    crates: ["sigo"],
    affectsCliBinary: true,
  },
];

function normalizeRepoPath(filePath) {
  return filePath.replaceAll("\\", "/").replace(/^\.\//, "");
}

function compareStrings(a, b) {
  return a.localeCompare(b);
}

export function isRustBuildGlobalInput(file) {
  const normalized = normalizeRepoPath(file);
  return RUST_BUILD_GLOBAL_INPUT_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isRustGlobalInput(file) {
  const normalized = normalizeRepoPath(file);
  return RUST_GLOBAL_INPUT_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isRustWorkspaceCratePath(file) {
  return RUST_WORKSPACE_CRATE_PATH.test(normalizeRepoPath(file));
}

export function matchRustExternalInput(file) {
  const normalized = normalizeRepoPath(file);
  for (const mapping of RUST_EXTERNAL_INPUT_MAPPINGS) {
    if (mapping.pattern.test(normalized)) {
      return {
        crates: [...mapping.crates],
        affectsCliBinary: mapping.affectsCliBinary,
      };
    }
  }
  return null;
}

export function isRustInput(file) {
  const normalized = normalizeRepoPath(file);
  return (
    isRustGlobalInput(normalized) ||
    isRustWorkspaceCratePath(normalized) ||
    matchRustExternalInput(normalized) !== null
  );
}

export function isRustCliBinaryInput(file) {
  const normalized = normalizeRepoPath(file);
  if (isRustBuildGlobalInput(normalized)) {
    return true;
  }
  if (NATIVE_CRATE_PATH.test(normalized) && !CLIENT_ONLY_CRATE_PATH.test(normalized)) {
    return true;
  }
  return matchRustExternalInput(normalized)?.affectsCliBinary === true;
}

/**
 * Load Cargo workspace metadata offline without resolving external registry dependencies.
 */
export function loadRustWorkspaceMetadata(workspaceRoot = DEFAULT_WORKSPACE_ROOT) {
  const stdout = execFileSync("cargo", ["metadata", "--no-deps", "--format-version", "1"], {
    cwd: workspaceRoot,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(stdout);
}

function resolveMemberDir(manifestPath, workspaceRoot) {
  const normalizedRoot = normalizeRepoPath(workspaceRoot).replace(/\/+$/, "");
  const normalizedManifest = normalizeRepoPath(manifestPath);
  const manifestDir = path.posix.dirname(normalizedManifest);
  const rel = path.posix.relative(normalizedRoot, manifestDir);
  if (!rel || rel === "." || rel.startsWith("../") || rel === "..") {
    return null;
  }
  return rel;
}

function buildWorkspaceGraph(metadata, workspaceRoot) {
  const root = workspaceRoot ?? metadata?.workspace_root ?? "";
  const memberIds = Array.isArray(metadata?.workspace_members)
    ? new Set(metadata.workspace_members)
    : null;
  const packages = Array.isArray(metadata?.packages)
    ? metadata.packages.filter((pkg) => !memberIds || memberIds.has(pkg.id))
    : [];

  const memberNames = new Set();
  const dirEntries = [];
  for (const pkg of packages) {
    if (!pkg || typeof pkg.name !== "string") continue;
    memberNames.add(pkg.name);
    if (typeof pkg.manifest_path === "string") {
      const relDir = resolveMemberDir(pkg.manifest_path, root);
      if (relDir) {
        dirEntries.push({ dir: relDir, name: pkg.name });
      }
    }
  }

  // Longest directory first ensures nested crates match their most specific owner.
  dirEntries.sort((a, b) => b.dir.length - a.dir.length || compareStrings(a.dir, b.dir));

  const reverseDeps = new Map([...memberNames].map((name) => [name, new Set()]));
  for (const pkg of packages) {
    if (!pkg || !memberNames.has(pkg.name)) continue;
    for (const dep of pkg.dependencies ?? []) {
      if (!dep || typeof dep.name !== "string") continue;
      if (!memberNames.has(dep.name)) continue;
      // Only link workspace member dependencies (normal, build, and dev).
      if (dep.path == null && dep.source != null) continue;
      const kind = dep.kind ?? "normal";
      if (kind !== "normal" && kind !== "build" && kind !== "dev") continue;
      reverseDeps.get(dep.name).add(pkg.name);
    }
  }

  return { memberNames, dirEntries, reverseDeps };
}

function ownerCrateForFile(file, dirEntries) {
  for (const entry of dirEntries) {
    if (file === entry.dir || file.startsWith(`${entry.dir}/`)) {
      return entry.name;
    }
  }
  return null;
}

/**
 * Pure computation of affected Rust workspace crates from changed repository paths and
 * `cargo metadata --no-deps --format-version 1` output.
 */
export function computeAffectedRustCrates({ changedFiles = [], metadata, workspaceRoot } = {}) {
  const { memberNames, dirEntries, reverseDeps } = buildWorkspaceGraph(metadata, workspaceRoot);
  const allCrates = [...memberNames].sort(compareStrings);
  const globalReasons = new Set();
  const directCrates = new Set();
  const reasons = new Set();

  for (const rawFile of changedFiles) {
    if (typeof rawFile !== "string" || rawFile.length === 0) continue;
    const file = normalizeRepoPath(rawFile);

    if (isRustGlobalInput(file)) {
      globalReasons.add(`Global Rust input: ${file}`);
      continue;
    }

    const owner = ownerCrateForFile(file, dirEntries);
    if (owner) {
      directCrates.add(owner);
      reasons.add(`${owner}: ${file}`);
      continue;
    }

    const external = matchRustExternalInput(file);
    if (external) {
      const matchedCrates = external.crates.filter((crate) => memberNames.has(crate));
      if (matchedCrates.length === 0) {
        globalReasons.add(`Unmapped external Rust input: ${file}`);
        continue;
      }
      for (const crate of matchedCrates) {
        directCrates.add(crate);
      }
      reasons.add(`External Rust input (${matchedCrates.join(", ")}): ${file}`);
      continue;
    }

    if (isRustWorkspaceCratePath(file)) {
      globalReasons.add(`Unowned Rust crate path: ${file}`);
    }
  }

  if (globalReasons.size > 0) {
    return {
      scope: "all",
      crates: allCrates,
      includesWasmRenderer: memberNames.has(WASM_RENDERER_CRATE),
      reasons: [...globalReasons].sort(compareStrings),
    };
  }

  if (directCrates.size === 0) {
    return {
      scope: "none",
      crates: [],
      includesWasmRenderer: false,
      reasons: [],
    };
  }

  const affected = new Set(directCrates);
  const queue = [...directCrates];
  while (queue.length > 0) {
    const current = queue.pop();
    for (const dependent of reverseDeps.get(current) ?? []) {
      if (!affected.has(dependent)) {
        affected.add(dependent);
        queue.push(dependent);
      }
    }
  }

  const crates = [...affected].sort(compareStrings);
  return {
    scope: "partial",
    crates,
    includesWasmRenderer: affected.has(WASM_RENDERER_CRATE),
    reasons: [...reasons].sort(compareStrings),
  };
}
