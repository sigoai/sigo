import type { ComputerSpace, SpaceRepository } from "./computer-spaces.ts";
import { cwdInWorktree, worktreeName } from "./worktree-rows.ts";

// Worktree entry (SIGO-199): list checkouts in the current Space's actual repository and which checkout already has a Space.
// The sidebar no longer draws disk worktree child rows (ADR-0022); the entry lists real checkouts from repository projection `worktrees`:
// checkouts with an existing Space open that Space directly without spawning a shell; checkouts without one create a new Space in that checkout directory.

/** A selectable checkout: path, display name, branch, and any Space residing on it. */
export interface WorktreeChoice {
  /** Worktree path from repository projection; also the folder for a new Space and the base for a new Worktree. */
  path: string;
  /** Directory name; the main checkout also uses its directory name and is marked by `main`. */
  name: string;
  /** Branch of this checkout; short commit hash for detached HEAD, or empty if unreadable. */
  branch: string;
  /** Main checkout of the repository (first entry of `git worktree list`). */
  main: boolean;
  /** Existing Space residing on this checkout, or undefined if none. */
  space: ComputerSpace | undefined;
}

function trimPath(path: string): string {
  return path.replace(/\/+$/, "") || "/";
}

/**
 * Existing Space on this checkout: same target core and matching actual checkout path in repository projection.
 * When projection cannot be computed in this pass (directory temporarily unreadable or git timeout),
 * fall back to the Space's `folder` to avoid creating a duplicate Space (SIGO-199 review K4).
 */
export function spaceAtCheckout(
  spaces: readonly ComputerSpace[],
  coreId: string,
  path: string,
): ComputerSpace | undefined {
  const target = trimPath(path);
  return spaces.find(({ coreId: owner, repository, folder }) => {
    if (owner !== coreId) return false;
    if (repository) return trimPath(repository.path) === target;
    return folder ? cwdInWorktree(folder, path) : false;
  });
}

/** All checkouts in the repository, main checkout first; each marks its existing Space (first in current sidebar order). */
export function worktreeChoices(
  repository: SpaceRepository | undefined,
  spaces: readonly ComputerSpace[],
  coreId: string,
): WorktreeChoice[] {
  if (!repository) return [];
  return repository.worktrees.map((worktree, index) => ({
    path: worktree.path,
    name: worktreeName(worktree.path),
    branch: worktree.branch ?? worktree.head ?? "",
    main: index === 0,
    space: spaceAtCheckout(spaces, coreId, worktree.path),
  }));
}

/**
 * Base checkout for creating a new Worktree: prefer the current Space's actual checkout, falling back to the main checkout if absent from the list.
 * The new branch is created from this checkout's HEAD, matching Environment's existing newWorktree semantics.
 */
export function worktreeBase(
  repository: SpaceRepository | undefined,
  choices: readonly WorktreeChoice[],
): WorktreeChoice | undefined {
  if (!repository) return undefined;
  return choices.find(({ path }) => trimPath(path) === trimPath(repository.path)) ?? choices[0];
}

/** Creation id for a Worktree gesture: reused across retries of the same request (checkout or Worktree name/branch), rotated when changed. */
export interface CreationGesture {
  key: string;
  id: string;
}

function gestureKey(request: { path: string; name?: string; branch?: string }): string {
  return JSON.stringify([request.path, request.name ?? "", request.branch ?? ""]);
}

/**
 * Reuse the previous creation id when the request payload is unchanged, and issue a new one when it changes (SIGO-199 review K5):
 * if the previous request actually succeeded after a lost response, switching to another checkout will not silently navigate back to the old Space.
 */
export function gestureCreation(
  previous: CreationGesture | undefined,
  request: { path: string; name?: string; branch?: string },
  newId: () => string = () => crypto.randomUUID(),
): CreationGesture {
  const key = gestureKey(request);
  return previous?.key === key ? previous : { key, id: newId() };
}
