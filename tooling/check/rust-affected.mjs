// Single source of Rust inputs and affected crates (ADR-0080), shared by check-affected.mjs and
// verification-plan.mjs.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { dirname } from "node:path/posix";

import { git } from "./git.mjs";

/** Global inputs that only configure the checks; they cannot change a compiled artifact. */
const GLOBAL_CHECK_INPUT =
  /^(?:(?:rustfmt|clippy|deny)\.toml$|\.config\/nextest\.toml$|tooling\/check\/rust-[^/]+\.(?:mjs|json)$)/;
const GLOBAL_BUILD_INPUT = /^(?:Cargo\.(?:toml|lock)$|rust-toolchain\.toml$|\.cargo\/)/;

/** Files outside every crate that a build script or a test reads. */
const EXTERNAL_INPUTS = [
  { pattern: /^proto\//, crates: ["sigo-protocol", "sigo-rpc", "sigo-types"] },
  { pattern: /^herdr\.lock\.toml$/, crates: ["herdr-client"] },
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
