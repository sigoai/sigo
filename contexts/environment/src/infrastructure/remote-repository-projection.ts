import { isAbsolute, join, posix } from "node:path";

import {
  repositoryProjectionSchema,
  type RepositoryCheckout,
  type RepositoryProjection,
  type RepositoryWorktree,
} from "../contract.ts";
import type { CoreMachineTarget } from "./core-port-types.ts";
import {
  buildHardenedReadOnlyGitArgs,
  GIT_HARDENING,
  GIT_HARDENING_ENV,
  type GitRunner,
  type ReadOnlyGitResult,
} from "./git.ts";
import { parseWorktreeList } from "./repository-projection.ts";
import { addWorktree, type NewWorktreeRequest, type WorktreeRejection } from "./worktree-add.ts";
import {
  canonicalMachinePath,
  listWorktreeEntries,
  machineWorktreePathKind,
  WorktreeCatalogTarget,
} from "./worktree-catalog.ts";

// Repository projection for `hc machine` targets (SIGO-200): all git and directory checks run on the target machine via
// core's `machine.exec`; local paths are never consulted. Without remote inotify watchers, cache briefly per request;
// layout polling and WS reconnect recovery recompute projections.

const READ_TIMEOUT_SECONDS = 5;
/** Without remote inotify, cache per request longer than layout polling (5s) to avoid full ssh round-trips every poll (SIGO-195 review C7). */
const CACHE_TTL_MS = 10_000;

interface CwdEntry {
  at: number;
  repository: Promise<{ commonDir: string; top: string } | undefined>;
}

interface RepositoryEntry {
  at: number;
  projection: Promise<RepositoryProjection | undefined>;
}

interface CheckoutEntry {
  at: number;
  checkout: Promise<RepositoryCheckout | undefined>;
}

function sameRoot(a: string, b: string): boolean {
  return posix.normalize(a) === posix.normalize(b);
}

/**
 * Line-based output of `git worktree list --porcelain` (git 2.34 lacks `-z`): blank lines separate records,
 * and `prunable` worktrees whose directories are gone are dropped. Field shape matches `parseWorktreeList`.
 */
export function parseWorktreeListLines(
  output: string,
): (RepositoryWorktree & { head: string | null })[] {
  const worktrees: (RepositoryWorktree & { head: string | null })[] = [];
  let current: (RepositoryWorktree & { head: string | null }) | undefined;
  let prunable = false;
  const flush = () => {
    if (current && !prunable) worktrees.push(current);
    current = undefined;
    prunable = false;
  };
  for (const line of output.split("\n")) {
    if (!line) {
      flush();
      continue;
    }
    const space = line.indexOf(" ");
    const key = space === -1 ? line : line.slice(0, space);
    const value = space === -1 ? "" : line.slice(space + 1);
    if (key === "worktree") {
      flush();
      current = { path: value, branch: null, head: null };
    } else if (!current) continue;
    else if (key === "branch") current.branch = value.replace(/^refs\/heads\//, "") || null;
    else if (key === "HEAD") current.head = value || null;
    else if (key === "prunable") prunable = true;
  }
  flush();
  return worktrees;
}

/** Entrypoint for running read-only git on a target machine via core; returns undefined on failure, timeout, or truncated output. */
export class RemoteRepositoryProjector {
  readonly #machine: CoreMachineTarget;
  readonly #cwds = new Map<string, CwdEntry>();
  readonly #repositories = new Map<string, RepositoryEntry>();
  readonly #checkouts = new Map<string, CheckoutEntry>();

  constructor(machine: CoreMachineTarget) {
    this.#machine = machine;
  }

  async project(
    places: readonly string[],
    signal?: AbortSignal,
  ): Promise<RepositoryProjection | undefined> {
    if (signal?.aborted) return undefined;
    let location: { commonDir: string; top: string } | undefined;
    for (const place of places) {
      location = await this.#repositoryOf(place, signal);
      if (location) break;
    }
    if (!location) return undefined;
    const projection = await this.#entry(location.commonDir, signal);
    if (!projection) return undefined;
    const checkout = await this.#checkoutCached(projection, location, signal);
    return checkout ? { ...projection, checkout } : undefined;
  }

  async addWorktree(
    base: string,
    request: NewWorktreeRequest,
    signal?: AbortSignal,
  ): Promise<{ kind: "added"; path: string } | { kind: "rejected"; reason: WorktreeRejection }> {
    if (signal?.aborted) return { kind: "rejected", reason: "failed" };
    const failed = { kind: "rejected", reason: "failed" } as const;
    const git = this.#writeGit(signal);
    const location = await this.#repositoryOf(base, signal);
    if (!location) return failed;
    const projection = await this.#entry(location.commonDir, signal);
    if (!projection?.worktrees.some(({ path }) => path === base)) return failed;
    const outcome = await addWorktree(git, projection, base, request, {
      exists: (path) => this.#pathExists(path, signal),
      same: async (a, b) => sameRoot(a, b),
    });
    if (outcome.kind === "rejected") return outcome;
    this.#repositories.delete(location.commonDir);
    this.#cwds.clear();
    for (const key of this.#checkouts.keys())
      if (key.startsWith(`${location.commonDir}\u0000`)) this.#checkouts.delete(key);
    void this.#entry(location.commonDir, signal);
    return { kind: "added", path: outcome.target };
  }

  worktreeTarget(signal?: AbortSignal): WorktreeCatalogTarget {
    const read = async (args: readonly string[], cwd: string): Promise<ReadOnlyGitResult> => {
      const built = buildHardenedReadOnlyGitArgs(args);
      if (!built.ok) return { ok: false, reason: "disallowed", subcommand: built.subcommand };
      const result = await this.#exec(["git", ...built.args], cwd, READ_TIMEOUT_SECONDS, signal);
      if (result?.code === 0) return { ok: true, stdout: result.stdout.toString("utf8") };
      return {
        ok: false,
        reason: "failed",
        exitCode: result?.code ?? null,
        stderr: result?.stderr.toString("utf8") ?? "",
      };
    };
    return new WorktreeCatalogTarget({
      read,
      write: this.#writeGit(signal),
      list: (cwd) => listWorktreeEntries(cwd, read, parseWorktreeList, parseWorktreeListLines),
      canonical: canonicalMachinePath,
      pathKind: machineWorktreePathKind(async (flag, path) => {
        const result = await this.#exec(["test", flag, path], null, READ_TIMEOUT_SECONDS, signal);
        if (result?.code === 0) return true;
        if (result?.code === 1) return false;
        throw new Error("Could not inspect the worktree path.");
      }),
    });
  }

  #readGit(signal?: AbortSignal): GitRunner {
    return {
      run: async (args, cwd, timeoutMs) => {
        const built = buildHardenedReadOnlyGitArgs(args);
        if (!built.ok) return undefined;
        const result = await this.#exec(
          ["git", ...built.args],
          cwd,
          timeoutMs ? Math.max(1, Math.ceil(timeoutMs / 1000)) : READ_TIMEOUT_SECONDS,
          signal,
        );
        return result && result.code === 0 ? result.stdout.toString("utf8") : undefined;
      },
    };
  }

  #writeGit(signal?: AbortSignal): GitRunner {
    return {
      run: async (args, cwd, timeoutMs) => {
        const result = await this.#exec(
          ["git", ...GIT_HARDENING, ...args],
          cwd,
          timeoutMs ? Math.max(1, Math.ceil(timeoutMs / 1000)) : READ_TIMEOUT_SECONDS,
          signal,
        );
        return result && result.code === 0 ? result.stdout.toString("utf8") : undefined;
      },
    };
  }

  /**
   * Run a program on the target machine. Inject only safe env overrides; vars like `GIT_DIR` in the target core's
   * own env cannot be stripped via `machine.exec` and are accepted from the trusted target (SIGO-200 review L8).
   * Truncated or timed-out output is never treated as a complete result (L9).
   */
  async #exec(
    argv: readonly string[],
    cwd: string | null,
    timeoutSeconds: number,
    signal?: AbortSignal,
  ): Promise<{ code: number | null; stdout: Buffer; stderr: Buffer } | undefined> {
    const timeout = AbortSignal.timeout((timeoutSeconds + 10) * 1000);
    try {
      const result = await this.#machine.exec(
        {
          argv,
          cwd,
          timeoutSeconds,
          env: { ...GIT_HARDENING_ENV, LC_ALL: "C" },
        },
        signal ? AbortSignal.any([signal, timeout]) : timeout,
      );
      if (result.timedOut || result.truncated) return undefined;
      return { code: result.code, stdout: result.stdout, stderr: result.stderr };
    } catch {
      // Cancellation only ends this read without throwing: layout polling treats it as unavailable for this tick (review M3).
      return undefined;
    }
  }

  async #pathExists(path: string, signal?: AbortSignal): Promise<boolean> {
    const result = await this.#exec(["test", "-e", path], null, READ_TIMEOUT_SECONDS, signal);
    return result?.code === 0;
  }

  #repositoryOf(
    cwd: string,
    signal?: AbortSignal,
  ): Promise<{ commonDir: string; top: string } | undefined> {
    if (!isAbsolute(cwd)) return Promise.resolve(undefined);
    const now = Date.now();
    const cached = this.#cwds.get(cwd);
    if (cached && now - cached.at < CACHE_TTL_MS) return cached.repository;
    const repository = this.#readGit(signal)
      .run(["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], cwd)
      .then((output): { commonDir: string; top: string } | undefined => {
        const lines = output?.split("\n").filter(Boolean);
        const top = lines?.[0];
        const commonDir = lines?.[1];
        if (!top || !commonDir) return undefined;
        return {
          top,
          commonDir: isAbsolute(commonDir) ? commonDir : posix.resolve(cwd, commonDir),
        };
      });
    const entry = { at: now, repository };
    this.#cwds.set(cwd, entry);
    void repository.then(
      () => {
        // Leaving an aborted read in cache would return undefined to the next client too; clear it for the next tick.
        if (signal?.aborted && this.#cwds.get(cwd) === entry) this.#cwds.delete(cwd);
      },
      () => {
        if (this.#cwds.get(cwd) === entry) this.#cwds.delete(cwd);
      },
    );
    return repository;
  }

  #entry(
    commonDir: string,
    signal?: AbortSignal,
  ): Promise<RepositoryProjection | undefined> | undefined {
    const now = Date.now();
    const existing = this.#repositories.get(commonDir);
    if (existing && now - existing.at < CACHE_TTL_MS) return existing.projection;
    const projection = this.#compute(commonDir, signal);
    const entry = { at: now, projection };
    this.#repositories.set(commonDir, entry);
    void projection.then(
      () => {
        if (signal?.aborted && this.#repositories.get(commonDir) === entry)
          this.#repositories.delete(commonDir);
      },
      () => {
        if (this.#repositories.get(commonDir) === entry) this.#repositories.delete(commonDir);
      },
    );
    return projection;
  }

  async #compute(
    commonDir: string,
    signal?: AbortSignal,
  ): Promise<RepositoryProjection | undefined> {
    const git = this.#readGit(signal);
    // Target machine's git may be older (Ubuntu 22.04 git 2.34 rejects `-z`): fall back to line parsing.
    const listed = await git.run(["worktree", "list", "--porcelain", "-z"], commonDir);
    const plain =
      listed === undefined
        ? await git.run(["worktree", "list", "--porcelain"], commonDir)
        : undefined;
    if (listed === undefined && plain === undefined) return undefined;
    const worktrees =
      listed === undefined ? parseWorktreeListLines(plain!) : parseWorktreeList(listed);
    const main = worktrees[0];
    if (!main) return undefined;
    const behind =
      main.branch === null
        ? undefined
        : await git.run(["rev-list", "--count", "HEAD..@{upstream}"], commonDir);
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

  /** Cache individual checkout branch/behind counts by TTL so multiple Spaces in the same repo skip redundant git calls (SIGO-195 review C7). */
  #checkoutCached(
    projection: RepositoryProjection,
    location: { commonDir: string; top: string },
    signal?: AbortSignal,
  ): Promise<RepositoryCheckout | undefined> {
    const key = `${location.commonDir}\u0000${location.top}`;
    const now = Date.now();
    const existing = this.#checkouts.get(key);
    if (existing && now - existing.at < CACHE_TTL_MS) return existing.checkout;
    const checkout = this.#checkout(projection, location, signal);
    const entry = { at: now, checkout };
    this.#checkouts.set(key, entry);
    void checkout.then(
      () => {
        if (signal?.aborted && this.#checkouts.get(key) === entry) this.#checkouts.delete(key);
      },
      () => {
        if (this.#checkouts.get(key) === entry) this.#checkouts.delete(key);
      },
    );
    return checkout;
  }

  async #checkout(
    projection: RepositoryProjection,
    location: { commonDir: string; top: string },
    signal?: AbortSignal,
  ): Promise<RepositoryCheckout | undefined> {
    const git = this.#readGit(signal);
    const worktree = projection.worktrees.find(({ path }) => sameRoot(path, location.top));
    let branch = worktree?.branch ?? null;
    let head = worktree?.branch ? null : (worktree?.head ?? null);
    if (!worktree) {
      const [ref, sha] = await Promise.all([
        git.run(["symbolic-ref", "-q", "--short", "HEAD"], location.top),
        git.run(["rev-parse", "--short=7", "HEAD"], location.top),
      ]);
      branch = ref?.trim() || null;
      head = branch ? null : sha?.trim() || null;
    }
    const main = projection.worktrees[0];
    const known = main && sameRoot(main.path, location.top) ? projection.behind : undefined;
    const behind =
      known !== undefined
        ? known
        : await git
            .run(["rev-list", "--count", "HEAD..@{upstream}"], location.top)
            .then((output) => {
              const count = output === undefined ? Number.NaN : Number(output.trim());
              return Number.isSafeInteger(count) && count >= 0 ? count : null;
            });
    return {
      path: location.top,
      branch,
      head,
      behind,
      linked: location.commonDir !== join(location.top, ".git"),
    };
  }
}

export type { RepositoryWorktree };
