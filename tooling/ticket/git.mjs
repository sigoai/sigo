// Single git read/write entrypoint for ticket workflows.
// Every command passes an explicit cwd rather than relying on process.cwd().
import { realpathSync } from "node:fs";
import { dirname } from "node:path";

import { commonDir, dirtyPaths, git, headTree, listPaths, workingTree } from "../check/git.mjs";

export { commonDir, dirtyPaths, git, headTree, listPaths, workingTree };

export const MAIN_BRANCH = "main";

function gitOk(cwd, args) {
  try {
    git(cwd, args);
    return true;
  } catch {
    return false;
  }
}

export function toplevel(cwd) {
  return realpathSync(git(cwd, ["rev-parse", "--show-toplevel"]));
}

/** Root directory of the primary checkout. */
export function mainRoot(cwd) {
  return dirname(commonDir(cwd));
}

export function currentBranch(cwd) {
  return git(cwd, ["branch", "--show-current"]);
}

export function headSha(cwd, short = false) {
  return git(cwd, ["rev-parse", ...(short ? ["--short"] : []), "HEAD"]);
}

/**
 * Commits in `<base>..HEAD` whose subject mentions any of the given ticket IDs (newest first).
 * @returns {{sha: string, subject: string}[]}
 */
export function ticketCommits(cwd, ids, base = MAIN_BRANCH) {
  const range = `${base}..HEAD`;
  return git(cwd, ["log", "--format=%h%x09%s", range])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [sha, ...subject] = line.split("\t");
      return { sha, subject: subject.join("\t") };
    })
    .filter((commit) => ids.some((id) => new RegExp(`\\b${id}\\b`).test(commit.subject)));
}

export function branchExists(cwd, branch) {
  return gitOk(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
}

export function isAncestor(cwd, ancestor, descendant) {
  return gitOk(cwd, ["merge-base", "--is-ancestor", ancestor, descendant]);
}

/** Local branch names. */
export function localBranches(cwd) {
  return git(cwd, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])
    .split("\n")
    .filter(Boolean);
}

/** Worktree path checking out `branch`, or null if none. */
export function worktreeOf(cwd, branch) {
  let path = null;
  for (const line of git(cwd, ["worktree", "list", "--porcelain"]).split("\n")) {
    if (line.startsWith("worktree ")) path = realpathSync(line.slice("worktree ".length));
    if (line === `branch refs/heads/${branch}`) return path;
  }
  return null;
}
