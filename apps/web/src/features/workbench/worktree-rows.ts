import type { RepositoryProjection } from "@sigo/environment/contract";

// Worktree name in Pane subtitles and path matching for which Worktree contains a given cwd.
// Repository projection provides only worktree paths and branches (ADR-0009); since SIGO-198 the sidebar groups by checkout and no longer draws child rows for disk worktrees.

/** Whether cwd is inside the worktree directory; compares by path segments so `/a/repo-other` does not match `/a/repo`. */
export function cwdInWorktree(cwd: string, path: string): boolean {
  const root = path.replace(/\/+$/, "");
  return root !== "" && (cwd === root || cwd.startsWith(`${root}/`));
}

/** Worktree directory name, ignoring trailing slashes. */
export function worktreeName(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const index = trimmed.lastIndexOf("/");
  return (index === -1 ? trimmed : trimmed.slice(index + 1)) || path;
}

/** Display name and branch of the Worktree containing the terminal cwd, or undefined if outside all worktrees or without projection. */
export function worktreeInfoAt(
  projection: RepositoryProjection | undefined,
  cwd: string | null | undefined,
): { name: string; branch: string | undefined } | undefined {
  if (!projection || !cwd) return undefined;
  const worktree = projection.worktrees.find(({ path }) => cwdInWorktree(cwd, path));
  if (!worktree) return undefined;
  return { name: worktreeName(worktree.path), branch: worktree.branch ?? undefined };
}

/** Display name of the Worktree containing the terminal cwd, or undefined if outside all worktrees or without projection. */
export function worktreeNameAt(
  projection: RepositoryProjection | undefined,
  cwd: string | null | undefined,
): string | undefined {
  return worktreeInfoAt(projection, cwd)?.name;
}
