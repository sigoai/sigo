import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";

import type {
  RepositoryWorktree,
  WorktreeBranchPlan,
  WorktreeIntent,
  WorktreeSource,
} from "../contract.ts";
import { gitWorktreeReader, type GitRunner, type ReadOnlyGitResult } from "./git.ts";
import { checkoutWorktree } from "./worktree-add.ts";

type ReadGit = (args: readonly string[], cwd: string) => Promise<ReadOnlyGitResult>;
type PathKind = "missing" | "directory" | "other";
type Location = WorktreeSource | undefined;
type GitCatalog = {
  source: WorktreeSource;
  main: string;
  checkouts: RepositoryWorktree[];
};

type BranchOutcome =
  | { path: string }
  | {
      problem: "invalid_branch" | "worktree_exists" | "worktree_failed" | "worktree_state_changed";
    };

export class WorktreeCatalogTarget {
  readonly #read: ReturnType<typeof gitWorktreeReader>;
  readonly #write: GitRunner;
  readonly #pathKind: (path: string) => Promise<PathKind>;
  readonly #list: (cwd: string) => Promise<RepositoryWorktree[]>;
  readonly #canonical: (path: string) => Promise<string>;

  constructor(options: {
    read: ReadGit;
    write: GitRunner;
    list: (cwd: string) => Promise<RepositoryWorktree[]>;
    pathKind?: (path: string) => Promise<PathKind>;
    canonical?: (path: string) => Promise<string>;
  }) {
    this.#read = gitWorktreeReader(options.read);
    this.#write = options.write;
    this.#list = options.list;
    this.#pathKind = options.pathKind ?? localPathKind;
    this.#canonical = options.canonical ?? realpath;
  }

  /** Resolve on the target without consulting the projection cache. */
  async location(place: string): Promise<Location> {
    if (!isAbsolute(place)) throw new Error("Repository path unavailable.");
    const checkout = await this.#read.checkout(place);
    if (checkout === undefined) return undefined;
    const commonDir = await this.#read.commonDirectory(place);
    if (!isAbsolute(checkout) || !isAbsolute(commonDir))
      throw new Error("Git returned an invalid checkout.");
    const [root, resolvedCommon] = await Promise.all([
      this.#canonical(checkout),
      this.#canonical(commonDir),
    ]);
    return { checkout: root, commonDir: resolvedCommon };
  }

  async catalog(source: WorktreeSource): Promise<GitCatalog> {
    const entries = await this.#list(source.checkout);
    const main = entries[0]?.path;
    if (!main) throw new Error("Git returned no worktrees.");
    const checkouts: RepositoryWorktree[] = [];
    // Bound parallel machine.exec calls for repositories with many worktrees.
    for (let offset = 0; offset < entries.length; offset += 8) {
      const batch = await Promise.all(
        entries.slice(offset, offset + 8).map(async (entry) => {
          const path = await this.verify(source, entry.path);
          return path
            ? { path, branch: entry.branch, head: entry.head?.slice(0, 7) ?? null }
            : undefined;
        }),
      );
      for (const entry of batch) if (entry) checkouts.push(entry);
    }
    if (!checkouts.some(({ path }) => path === source.checkout))
      throw new Error("The source checkout is no longer available.");
    return { source, main: await this.#canonical(main), checkouts };
  }

  async verify(source: WorktreeSource, path: string): Promise<string | undefined> {
    if ((await this.#pathKind(path)) !== "directory") return undefined;
    const found = await this.location(path);
    if (found?.commonDir === source.commonDir && found.checkout === (await this.#canonical(path)))
      return found.checkout;
    return undefined;
  }

  async branchIntent(catalog: GitCatalog, branch: string): Promise<WorktreeIntent> {
    // Slash becomes one path component. An existing directory catches any name collision on the target.
    const name = branch.replaceAll("/", "+");
    if (name.startsWith("-") || new TextEncoder().encode(name).length > 255 || name.includes("\\"))
      return { kind: "invalid" };
    const base = catalog.source.checkout;
    if (!(await this.#read.validBranch(branch, base))) return { kind: "invalid" };
    const existing = catalog.checkouts.find((entry) => entry.branch === branch);
    if (existing) return { kind: "open", path: existing.path };

    const parent = join(dirname(catalog.main), `${basename(catalog.main)}.worktrees`);
    const path = join(parent, name);
    const parentKind = await this.#pathKind(parent);
    if (
      parentKind === "other" ||
      (parentKind === "directory" && (await this.#pathKind(path)) !== "missing")
    )
      return { kind: "conflict", path };

    return (await this.#read.hasLocalBranch(branch, base))
      ? { kind: "existing-branch", path }
      : { kind: "new-branch", path };
  }

  async forBranch(
    catalog: GitCatalog,
    branch: string,
    expected: WorktreeBranchPlan,
    admit?: () => void,
  ): Promise<BranchOutcome> {
    const intent = await this.branchIntent(catalog, branch);
    switch (intent.kind) {
      case "invalid":
        return { problem: "invalid_branch" };
      case "conflict":
        return { problem: "worktree_exists" };
      case "open":
        return intent.path === expected.path
          ? { path: intent.path }
          : { problem: "worktree_state_changed" };
    }
    if (intent.kind !== expected.kind || intent.path !== expected.path)
      return { problem: "worktree_state_changed" };
    const source = catalog.source;
    await checkoutWorktree(
      this.#write,
      source.checkout,
      intent.path,
      branch,
      intent.kind === "new-branch",
      admit,
    );
    // Read back even if Git timed out or its reply was lost. Also handles another client adding the branch.
    const after = await this.catalog(source);
    const next = await this.branchIntent(after, branch);
    if (next.kind === "open") {
      return next.path === intent.path
        ? { path: next.path }
        : { problem: "worktree_state_changed" };
    }
    return { problem: next.kind === "conflict" ? "worktree_exists" : "worktree_failed" };
  }
}

async function localPathKind(path: string): Promise<PathKind> {
  try {
    return (await lstat(path)).isDirectory() ? "directory" : "other";
  } catch (error) {
    if (typeof error === "object" && error && "code" in error && error.code === "ENOENT")
      return "missing";
    throw error;
  }
}

export function machineWorktreePathKind(test: (flag: string, path: string) => Promise<boolean>) {
  return async (path: string): Promise<PathKind> => {
    if (await test("-L", path)) return "other";
    if (await test("-d", path)) return "directory";
    return (await test("-e", path)) ? "other" : "missing";
  };
}

export async function listWorktreeEntries(
  cwd: string,
  read: ReadGit,
  parse: (value: string) => RepositoryWorktree[],
  parseLines?: (value: string) => RepositoryWorktree[],
): Promise<RepositoryWorktree[]> {
  const result = await read(["worktree", "list", "--porcelain", "-z"], cwd);
  if (result.ok) return parse(result.stdout);
  if (parseLines && result.reason === "failed" && result.exitCode === 129) {
    const legacy = await read(["worktree", "list", "--porcelain"], cwd);
    if (legacy.ok) return parseLines(legacy.stdout);
  }
  throw new Error("Git could not list the checkouts.");
}

export const canonicalMachinePath = async (path: string): Promise<string> => normalize(path);
