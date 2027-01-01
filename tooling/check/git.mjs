// Minimal git helpers for the quality gates.
// Every command passes an explicit cwd rather than relying on process.cwd().
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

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
