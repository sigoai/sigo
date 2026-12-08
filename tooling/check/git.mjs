// Minimal git helpers for public quality-gate lock and tree-hash recording.
// Every command passes an explicit cwd rather than relying on process.cwd().
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";

export function git(cwd, args, options = {}) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  }).trimEnd();
}

/** Shared git directory across all worktrees (resolved to realpath). */
export function commonDir(cwd) {
  return realpathSync(resolve(cwd, git(cwd, ["rev-parse", "--git-common-dir"])));
}

/** Uncommitted or untracked (non-ignored) paths using -z to preserve raw names. */
export function dirtyPaths(cwd) {
  const entries = execFileSync("git", ["status", "--porcelain", "-z"], {
    cwd,
    encoding: "utf8",
  }).split("\0");
  const paths = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (!entry) continue;
    paths.push(entry.slice(3));
    if (entry[0] === "R" || entry[0] === "C") index++;
  }
  return paths;
}

/** Formats up to `limit` paths for diagnostic messages. */
export function listPaths(paths, limit = 5) {
  const shown = paths.slice(0, limit).join(", ");
  return paths.length > limit ? `${shown} (${paths.length} total)` : shown;
}

/** Tree hash for `ref` (default HEAD). Equals workingTree() when working tree is clean. */
export function headTree(cwd, ref = "HEAD") {
  return git(cwd, ["rev-parse", `${ref}^{tree}`]);
}

/** Tree hash for current working tree (tracked + untracked, excluding ignored) via a temporary index. */
export function workingTree(cwd) {
  const temp = mkdtempSync(join(tmpdir(), "sigo-check-index-"));
  const env = { ...process.env, GIT_INDEX_FILE: join(temp, "index") };
  try {
    git(cwd, ["read-tree", "HEAD"], { env });
    git(cwd, ["add", "-A"], { env });
    return git(cwd, ["write-tree"], { env });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
