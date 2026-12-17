// Rust workspace affected-crate analysis powered by offline `cargo metadata` (ADR-0080).
// Shared single source of truth for `tooling/check/check-affected.mjs` and
// `tooling/check/verification-plan.mjs`.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

const RUST_WORKSPACE_CRATE_PATH = /^(?:crates|packages\/terminal-renderer\/crates)\//;
const NATIVE_CRATE_PATH = /^crates\//;

// Non-crate repository files consumed by Rust build scripts or tests (order matters: specific
// golden-vector subdirectories precede the general vectors/ fallback).
export const RUST_EXTERNAL_INPUT_MAPPINGS = [
  {
    pattern: /^proto\//,
    crates: ["sigo-protocol"],
    affectsCliBinary: true,
  },
  {
    pattern: /^herdr\.lock\.toml$/,
    crates: ["herdr-client"],
    affectsCliBinary: true,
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
    crates: ["sigo-daemon"],
    affectsCliBinary: false,
  },
  {
    pattern: /^packages\/golden-vectors\/vectors\//,
    crates: ["herdr-client", "sigo-channel", "sigo-records", "sigo-daemon"],
    affectsCliBinary: false,
  },
  {
    pattern: /^contexts\/conversations\/test\/fixtures\//,
    crates: ["sigo-daemon"],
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
  if (isRustBuildGlobalInput(normalized) || NATIVE_CRATE_PATH.test(normalized)) {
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
