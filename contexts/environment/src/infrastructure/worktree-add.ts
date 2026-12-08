import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";

import type { RepositoryProjection } from "../contract.ts";
import type { GitRunner } from "./git.ts";

// Create worktree (ADR-0008): fixed target `<repo-parent>/<repo-name>.worktrees/<name>`, validate branch via
// `git check-ref-format --branch`, then create from the selected worktree HEAD with `git worktree add -b`.
// This is the environment's only write git invocation: beyond ADR-0009 overrides, disable repo-level
// filter drivers, submodule recursion, and auto gc during checkout; hooks are disabled via `core.hooksPath=/dev/null`.

/** Same rule as worktreeNameSchema in `@sigo/layout/contract`; environment never trusts caller validation. */
const NAME = /^[a-z0-9_-]{1,32}$/;

/** Checking out a large repository can exceed the read-only command timeout. */
const ADD_TIMEOUT_MS = 60_000;

/** User-configured filters (such as global git-lfs) still apply; repo-scoped ones (local, worktree, and includes) are disabled. */
const TRUSTED_SCOPES = new Set(["system", "global", "command"]);

export interface NewWorktreeRequest {
  name: string;
  branch: string;
}

export type WorktreeRejection = "name" | "branch" | "exists" | "failed";

export type WorktreeAddOutcome =
  | { kind: "added"; target: string }
  | { kind: "rejected"; reason: WorktreeRejection };

/** Target directory for a new worktree: `<repo-name>.worktrees/<name>` next to the main worktree (first in projection). */
export function worktreeTarget(projection: RepositoryProjection, name: string): string | undefined {
  const main = projection.worktrees[0]?.path;
  if (!main || !isAbsolute(main) || !NAME.test(name)) return undefined;
  return join(dirname(main), `${basename(main)}.worktrees`, name);
}

/** Check whether two paths refer to the same directory (resolved via realpath, so symlinks like `/tmp` and `/private/tmp` match). */
export async function samePath(a: string, b: string): Promise<boolean> {
  if (a === b) return true;
  const [left, right] = await Promise.all([realpath(a).catch(() => a), realpath(b).catch(() => b)]);
  return left === right;
}

/** Repo-configured filter drivers: blank out smudge / clean / process and set required=false per driver. Returns undefined if any driver name cannot be safely passed via `-c`. */
function untrustedFilterOverrides(listing: string): string[] | undefined {
  const drivers = new Set<string>();
  const fields = listing.split("\0");
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const scope = fields[index] ?? "";
    const key = (fields[index + 1] ?? "").split("\n", 1)[0] ?? "";
    if (TRUSTED_SCOPES.has(scope) || !key.toLowerCase().startsWith("filter.")) continue;
    const dot = key.lastIndexOf(".");
    // `filter.<key>` without a subsection does not define a driver; git ignores it.
    if (dot <= "filter".length) continue;
    const driver = key.slice("filter.".length, dot);
    if (driver.includes("=")) return undefined;
    drivers.add(driver);
  }
  return [...drivers].flatMap((driver) => [
    "-c",
    `filter.${driver}.smudge=`,
    "-c",
    `filter.${driver}.clean=`,
    "-c",
    `filter.${driver}.process=`,
    "-c",
    `filter.${driver}.required=false`,
  ]);
}

/**
 * Create a new worktree in the repository of `base` (a worktree path in `projection`).
 * If the target directory is already a worktree of this repo on the same branch, treat it as already created (idempotent retry).
 * `files` lets remote targets run realpath and existence checks on the target machine (SIGO-200); defaults to local fs.
 */
export async function addWorktree(
  git: GitRunner,
  projection: RepositoryProjection,
  base: string,
  { name, branch }: NewWorktreeRequest,
  files: {
    exists?: (path: string) => Promise<boolean>;
    same?: (a: string, b: string) => Promise<boolean>;
  } = {},
): Promise<WorktreeAddOutcome> {
  const exists = files.exists ?? (async (path: string) => existsSync(path));
  const same = files.same ?? samePath;
  const target = worktreeTarget(projection, name);
  if (!target) return { kind: "rejected", reason: "name" };

  for (const worktree of projection.worktrees)
    if (await same(worktree.path, target))
      return worktree.branch === branch
        ? { kind: "added", target }
        : { kind: "rejected", reason: "exists" };

  const checked = await git.run(["check-ref-format", "--branch", branch], base);
  if (checked?.trim() !== branch) return { kind: "rejected", reason: "branch" };
  if (await exists(target)) return { kind: "rejected", reason: "exists" };
  const taken = await git.run(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], base);
  if (taken !== undefined) return { kind: "rejected", reason: "exists" };

  const added = await checkoutWorktree(git, base, target, branch, true);
  return added ? { kind: "added", target } : { kind: "rejected", reason: "failed" };
}

/** All worktree writes share the hardened Git configuration, including checkout of an existing ref. */
export async function checkoutWorktree(
  git: GitRunner,
  base: string,
  target: string,
  branch: string,
  createBranch: boolean,
  admit?: () => void,
): Promise<boolean> {
  const listing = await git.run(["config", "--show-scope", "--list", "-z"], base);
  const filters = listing === undefined ? undefined : untrustedFilterOverrides(listing);
  if (!filters) return false;

  admit?.();
  const added = await git.run(
    [
      ...filters,
      "-c",
      "submodule.recurse=false",
      "-c",
      "gc.auto=0",
      "worktree",
      "add",
      "--quiet",
      ...(!createBranch ? ["--no-guess-remote"] : ["-b", branch]),
      "--",
      target,
      createBranch ? "HEAD" : branch,
    ],
    base,
    ADD_TIMEOUT_MS,
  );
  return added !== undefined;
}
