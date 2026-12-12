import { existsSync, watch, type FSWatcher } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";

import {
  repositoryProjectionSchema,
  type RepositoryCheckout,
  type RepositoryProjection,
  type RepositoryWorktree,
} from "../contract.ts";
import {
  createHardenedWriteGitRunner,
  createReadOnlyGitRunner,
  type GitRunner,
  type ReadOnlyGitRunner,
} from "./git.ts";
import {
  addWorktree,
  samePath,
  type NewWorktreeRequest,
  type WorktreeRejection,
} from "./worktree-add.ts";
import { listWorktreeEntries, WorktreeCatalogTarget } from "./worktree-catalog.ts";

// Repository projection (ADR-0009): derive the repository and checkout from a Space's place (first Terminal cwd,
// falling back to Space folder if unavailable), computing checkout branch, behind count, and repository worktrees.
// Runs only read-only commands with overrides blocking executable repo config options; never fetches or runs status.
// Results are cached per repository (git common dir) and recomputed after debounced watches on HEAD, refs, packed-refs, and worktrees.
// Since SIGO-198, ownership follows the place rather than pane voting, allowing linked worktrees to appear separately from the main checkout.

const COMMAND_TIMEOUT_MS = 3000;
const DEBOUNCE_MS = 150;
/** Short TTL for cwd -> repository resolution so creating or deleting `.git` in a directory is picked up soon. */
const CWD_TTL_MS = 30_000;
/** Stop watching and drop cache for repositories not queried within this idle window. */
const REPOSITORY_IDLE_MS = 10 * 60_000;

export interface RepositoryProjectorOptions {
  /** Path to git executable; defaults to resolving `git` on PATH. */
  git?: string;
  timeoutMs?: number;
  debounceMs?: number;
}

interface CwdEntry {
  at: number;
  repository: Promise<RepositoryLocation | undefined>;
}

/** Repository containing a place: git common dir (identity) and its checkout root directory. */
interface RepositoryLocation {
  commonDir: string;
  top: string;
}

interface CheckoutEntry {
  /** Repository projection generation when this behind count was computed; stale values are discarded after recompute. */
  generation: number;
  behind: Promise<number | null>;
}

interface RepositoryEntry {
  commonDir: string;
  usedAt: number;
  projection: Promise<RepositoryProjection | undefined>;
  watchers: FSWatcher[];
  worktreesWatcher: FSWatcher | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Changes arrived during debounce: recompute once more after the current round finishes. */
  generation: number;
  /** Behind count per checkout directory; cleared whenever the repository changes. */
  checkouts: Map<string, CheckoutEntry>;
}

/** Parse worktrees from `git worktree list -z` output; records end with an empty field. `prunable` worktrees are dropped. */
export function parseWorktreeList(
  output: string,
): (RepositoryWorktree & { head: string | null })[] {
  const worktrees: (RepositoryWorktree & { head: string | null })[] = [];
  let current: (RepositoryWorktree & { head: string | null }) | undefined;
  let prunable = false;
  for (const field of output.split("\0")) {
    if (!field) {
      if (current && !prunable) worktrees.push(current);
      current = undefined;
      prunable = false;
      continue;
    }
    const space = field.indexOf(" ");
    const key = space === -1 ? field : field.slice(0, space);
    const value = space === -1 ? "" : field.slice(space + 1);
    if (key === "worktree") current = { path: value, branch: null, head: null };
    else if (!current) continue;
    else if (key === "branch") current.branch = value.replace(/^refs\/heads\//, "") || null;
    else if (key === "HEAD") current.head = value || null;
    else if (key === "prunable") prunable = true;
  }
  if (current && !prunable) worktrees.push(current);
  return worktrees;
}

/** Check whether two paths have the same checkout root: ignores trailing slashes; callers handle realpath differences. */
function sameRoot(a: string, b: string): boolean {
  return a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
}

/**
 * Environment-side repository projector. `project(places)` picks the first place that resolves to a repository and returns
 * its repository and checkout projection (SIGO-198), or undefined outside a repo. Notifies subscribers on changes.
 * React-free, shared by desktop main process and Host daemon.
 */
export class RepositoryProjector {
  readonly #git: ReadOnlyGitRunner;
  readonly #writeGit: GitRunner;
  readonly #debounceMs: number;
  readonly #cwds = new Map<string, CwdEntry>();
  readonly #repositories = new Map<string, RepositoryEntry>();
  readonly #listeners = new Set<() => void>();
  #closed = false;

  constructor(options: RepositoryProjectorOptions = {}) {
    const git = options.git ?? "git";
    const timeoutMs = options.timeoutMs ?? COMMAND_TIMEOUT_MS;
    this.#git = createReadOnlyGitRunner({ git, timeoutMs });
    this.#writeGit = createHardenedWriteGitRunner(git, timeoutMs);
    this.#debounceMs = options.debounceMs ?? DEBOUNCE_MS;
  }

  /**
   * Project the repository and checkout for a Space: usually given one place (first Terminal cwd, or Space folder),
   * or falls through in order without pane voting. Failures yield undefined without throwing.
   */
  async project(places: readonly string[]): Promise<RepositoryProjection | undefined> {
    if (this.#closed) return undefined;
    this.#sweep();
    let location: RepositoryLocation | undefined;
    for (const place of places) {
      location = await this.#repositoryOf(place);
      if (location) break;
    }
    if (!location || this.#closed) return undefined;
    const entry = this.#entry(location.commonDir);
    const projection = await entry.projection;
    if (!projection || this.#closed) return undefined;
    const checkout = await this.#checkout(entry, projection, location);
    return checkout ? { ...projection, checkout } : undefined;
  }

  /**
   * Create a new worktree in `base`'s repository (ADR-0008), immediately recompute that repository's projection,
   * and return the new worktree path from the projection (used as its identifier by create-terminal and sidebar).
   * `base` must be an existing worktree in the projection.
   */
  async addWorktree(
    base: string,
    request: NewWorktreeRequest,
  ): Promise<{ kind: "added"; path: string } | { kind: "rejected"; reason: WorktreeRejection }> {
    const failed = { kind: "rejected", reason: "failed" } as const;
    if (this.#closed) return failed;
    const location = await this.#repositoryOf(base);
    if (!location || this.#closed) return failed;
    const entry = this.#entry(location.commonDir);
    const projection = await entry.projection;
    if (!projection?.worktrees.some(({ path }) => path === base)) return failed;
    const outcome = await addWorktree(this.#writeGit, projection, base, request);
    if (outcome.kind === "rejected") return outcome;
    clearTimeout(entry.timer);
    await this.#recompute(entry);
    const after = await entry.projection;
    for (const { path } of after?.worktrees ?? [])
      if (await samePath(path, outcome.target)) return { kind: "added", path };
    return failed;
  }

  worktreeTarget(signal?: AbortSignal): WorktreeCatalogTarget {
    const read = (args: readonly string[], cwd: string) => this.#git.run(args, cwd, { signal });
    return new WorktreeCatalogTarget({
      read,
      write: this.#writeGit,
      list: (cwd) => listWorktreeEntries(cwd, read, parseWorktreeList),
    });
  }

  /** Invoke `listener` when a repository recomputes to a different projection; returns an unsubscribe function. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  close(): void {
    this.#closed = true;
    for (const entry of this.#repositories.values()) this.#release(entry);
    this.#repositories.clear();
    this.#cwds.clear();
    this.#listeners.clear();
  }

  async #run(args: readonly string[], cwd: string): Promise<string | undefined> {
    const result = await this.#git.run(args, cwd);
    return result.ok ? result.stdout : undefined;
  }

  /** Git common dir and checkout root (both realpaths) for a place, or undefined if not in a repository. */
  #repositoryOf(cwd: string): Promise<RepositoryLocation | undefined> {
    if (!isAbsolute(cwd)) return Promise.resolve(undefined);
    const now = Date.now();
    const cached = this.#cwds.get(cwd);
    if (cached && now - cached.at < CWD_TTL_MS) return cached.repository;
    const repository = this.#run(
      ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"],
      cwd,
    ).then(async (output): Promise<RepositoryLocation | undefined> => {
      const lines = output?.split("\n").filter(Boolean);
      const top = lines?.[0];
      const commonDir = lines?.[1];
      if (!top || !commonDir) return undefined;
      const [root, common] = await Promise.all([
        realpath(top).catch(() => top),
        realpath(resolve(cwd, commonDir)).catch(() => resolve(cwd, commonDir)),
      ]);
      return { commonDir: common, top: root };
    });
    this.#cwds.set(cwd, { at: now, repository });
    return repository;
  }

  /**
   * Branch, short SHA, and behind count for the place's checkout (SIGO-198). Worktree listing usually already has
   * branch and HEAD; falls back to querying git directly on concurrent edits or path format mismatches.
   * Behind count compares this checkout's HEAD to upstream; main checkout reuses the repository projection's count.
   */
  async #checkout(
    entry: RepositoryEntry,
    projection: RepositoryProjection,
    location: RepositoryLocation,
  ): Promise<RepositoryCheckout | undefined> {
    const worktree = projection.worktrees.find(({ path }) => sameRoot(path, location.top));
    let branch = worktree?.branch ?? null;
    let head = worktree?.branch ? null : (worktree?.head ?? null);
    if (!worktree) {
      const [ref, sha] = await Promise.all([
        this.#run(["symbolic-ref", "-q", "--short", "HEAD"], location.top),
        this.#run(["rev-parse", "--short=7", "HEAD"], location.top),
      ]);
      branch = ref?.trim() || null;
      head = branch ? null : sha?.trim() || null;
    }
    const main = projection.worktrees[0];
    const known = main && sameRoot(main.path, location.top) ? projection.behind : undefined;
    return {
      path: location.top,
      branch,
      head,
      behind: await this.#behind(entry, location.top, known),
      // Main checkout's common dir is its own `.git`; anything else is a linked worktree (matching Herdr App).
      linked: location.commonDir !== join(location.top, ".git"),
    };
  }

  /** Behind count for a checkout, cached by repository projection generation; skips git when `known` is provided. */
  #behind(
    entry: RepositoryEntry,
    path: string,
    known: number | null | undefined,
  ): Promise<number | null> {
    if (known !== undefined) return Promise.resolve(known);
    const cached = entry.checkouts.get(path);
    if (cached?.generation === entry.generation) return cached.behind;
    const behind = this.#run(["rev-list", "--count", "HEAD..@{upstream}"], path).then((output) => {
      const count = output === undefined ? Number.NaN : Number(output.trim());
      return Number.isSafeInteger(count) && count >= 0 ? count : null;
    });
    entry.checkouts.set(path, { generation: entry.generation, behind });
    return behind;
  }

  #entry(commonDir: string): RepositoryEntry {
    const existing = this.#repositories.get(commonDir);
    if (existing) {
      existing.usedAt = Date.now();
      return existing;
    }
    const entry: RepositoryEntry = {
      commonDir,
      usedAt: Date.now(),
      projection: this.#compute(commonDir),
      watchers: [],
      worktreesWatcher: undefined,
      timer: undefined,
      generation: 0,
      checkouts: new Map(),
    };
    this.#repositories.set(commonDir, entry);
    this.#watch(entry);
    return entry;
  }

  async #compute(commonDir: string): Promise<RepositoryProjection | undefined> {
    // Run inside commonDir so it does not depend on any worktree still existing; HEAD is the main worktree's HEAD.
    const listed = await this.#run(["worktree", "list", "--porcelain", "-z"], commonDir);
    if (listed === undefined) return undefined;
    const worktrees = parseWorktreeList(listed);
    const main = worktrees[0];
    if (!main) return undefined;
    const behind =
      main.branch === null
        ? undefined
        : await this.#run(["rev-list", "--count", "HEAD..@{upstream}"], commonDir);
    const count = behind === undefined ? Number.NaN : Number(behind.trim());
    const mainBehind = Number.isSafeInteger(count) && count >= 0 ? count : null;
    const mainHead = main.branch === null && main.head ? main.head.slice(0, 7) : null;
    const projection = repositoryProjectionSchema.safeParse({
      commonDir,
      branch: main.branch,
      head: mainHead,
      behind: mainBehind,
      worktrees: worktrees.map(({ path, branch, head }) => ({
        path,
        branch,
        head: head ? head.slice(0, 7) : null,
      })),
      // Cache holds the main checkout view; `project()` swaps it for the Space's actual checkout (SIGO-198).
      checkout: {
        path: main.path,
        branch: main.branch,
        head: mainHead,
        behind: mainBehind,
        linked: commonDir !== join(main.path, ".git"),
      },
    });
    return projection.success ? projection.data : undefined;
  }

  #watch(entry: RepositoryEntry): void {
    const { commonDir } = entry;
    const changed = () => this.#schedule(entry);
    const add = (path: string, recursive: boolean, filter?: (name: string) => boolean) => {
      try {
        const watcher = watch(path, { recursive, persistent: false }, (_event, name) => {
          if (!filter || !name || filter(name)) changed();
        });
        watcher.on("error", () => watcher.close());
        return watcher;
      } catch {
        // Missing or unreadable directory: skip watching here and compute on demand.
        return undefined;
      }
    };
    const root = add(commonDir, false, (name) => {
      if (name === "worktrees") this.#watchWorktrees(entry, changed);
      return name === "HEAD" || name === "packed-refs" || name === "worktrees";
    });
    const refs = add(join(commonDir, "refs"), true);
    entry.watchers = [root, refs].filter((watcher) => watcher !== undefined);
    this.#watchWorktrees(entry, changed);
  }

  /** Linked worktree HEAD lives at `worktrees/<name>/HEAD`; watch only HEAD and worktree additions/removals, ignoring frequent index writes. */
  #watchWorktrees(entry: RepositoryEntry, changed: () => void): void {
    entry.worktreesWatcher?.close();
    entry.worktreesWatcher = undefined;
    const path = join(entry.commonDir, "worktrees");
    if (!existsSync(path)) return;
    try {
      const watcher = watch(path, { recursive: true, persistent: false }, (_event, name) => {
        const file = name ?? "";
        if (!file || !file.includes("/") || basename(file) === "HEAD") changed();
      });
      watcher.on("error", () => watcher.close());
      entry.worktreesWatcher = watcher;
    } catch {
      // Same as above: if watching fails, fall back to the next request.
    }
  }

  #schedule(entry: RepositoryEntry): void {
    if (this.#closed || this.#repositories.get(entry.commonDir) !== entry) return;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void this.#recompute(entry), this.#debounceMs);
  }

  async #recompute(entry: RepositoryEntry): Promise<void> {
    entry.timer = undefined;
    const generation = ++entry.generation;
    // Branch and upstream may have changed: stale per-checkout behind counts are no longer valid.
    entry.checkouts.clear();
    const before = await entry.projection;
    const next = this.#compute(entry.commonDir);
    entry.projection = next;
    const after = await next;
    if (this.#closed || generation !== entry.generation) return;
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    for (const listener of this.#listeners) listener();
  }

  #sweep(): void {
    const now = Date.now();
    for (const [commonDir, entry] of this.#repositories) {
      if (now - entry.usedAt < REPOSITORY_IDLE_MS) continue;
      this.#release(entry);
      this.#repositories.delete(commonDir);
    }
    for (const [cwd, cached] of this.#cwds)
      if (now - cached.at >= CWD_TTL_MS) this.#cwds.delete(cwd);
  }

  #release(entry: RepositoryEntry): void {
    clearTimeout(entry.timer);
    for (const watcher of entry.watchers) watcher.close();
    entry.worktreesWatcher?.close();
  }
}
