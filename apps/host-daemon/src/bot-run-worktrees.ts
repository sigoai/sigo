import { execFile } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const GIT_WORKTREE_TIMEOUT_MS = 15_000;

export interface ActiveWorktreeEntry {
  readonly botId: string;
  readonly runId: string;
  readonly repoRoot: string;
  readonly worktreePath: string;
}

export interface PreparedWorktree {
  readonly runCwd: string;
  readonly entry?: ActiveWorktreeEntry | undefined;
}

export function sanitizePathSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) || "run";
}

/** Terminal key shared by the run supervisor, worktree registry, and queued fact handling. */
export function runTerminalKey(coreId: string, address: string): string {
  return `${coreId}\u0000${address}`;
}

async function runGitCommand(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
    timeout: GIT_WORKTREE_TIMEOUT_MS,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return stdout.trim();
}

async function prepareIsolatedWorktree(input: {
  readonly stateDirectory: string;
  readonly botId: string;
  readonly runId: string;
  readonly cwd: string;
  readonly branch?: string | undefined;
}): Promise<PreparedWorktree> {
  let repoRoot: string;
  try {
    repoRoot = await runGitCommand(input.cwd, ["rev-parse", "--show-toplevel"]);
    if (!repoRoot) return { runCwd: input.cwd };
    await runGitCommand(repoRoot, ["rev-parse", "--verify", "HEAD"]);
  } catch {
    // Not inside a git repository or unborn repository without commits: fall back cleanly to `input.cwd`.
    return { runCwd: input.cwd };
  }

  const worktreePath = join(
    input.stateDirectory,
    "bot-worktrees",
    sanitizePathSegment(input.botId),
    sanitizePathSegment(input.runId),
  );
  mkdirSync(dirname(worktreePath), { recursive: true, mode: 0o700 });

  let ref = "HEAD";
  if (input.branch?.trim()) {
    try {
      await runGitCommand(repoRoot, ["rev-parse", "--verify", input.branch.trim()]);
      ref = input.branch.trim();
    } catch {
      ref = "HEAD";
    }
  }

  try {
    await runGitCommand(repoRoot, ["worktree", "add", "--detach", worktreePath, ref]);
  } catch {
    rmSync(worktreePath, { recursive: true, force: true });
    return { runCwd: input.cwd };
  }

  const relSubdir = relative(resolve(repoRoot), resolve(input.cwd));
  const runCwd =
    relSubdir && !relSubdir.startsWith("..") ? join(worktreePath, relSubdir) : worktreePath;
  return {
    runCwd,
    entry: {
      botId: input.botId,
      runId: input.runId,
      repoRoot,
      worktreePath,
    },
  };
}

export async function removeIsolatedWorktree(entry: ActiveWorktreeEntry): Promise<void> {
  try {
    await runGitCommand(entry.repoRoot, ["worktree", "remove", "--force", entry.worktreePath]);
  } catch {
    // Worktree may already have been pruned or repo moved; remove directory best-effort below.
  }
  rmSync(entry.worktreePath, { recursive: true, force: true });
}

/** Per-Bot isolated Git worktrees, tracked by terminal key and by Bot for cleanup on deletion. */
export class BotWorktreeRegistry {
  readonly #stateDirectory: string | undefined;
  readonly #byTerminal = new Map<string, ActiveWorktreeEntry>();
  readonly #byBot = new Map<string, Set<ActiveWorktreeEntry>>();

  constructor(stateDirectory: string | undefined) {
    this.#stateDirectory = stateDirectory;
  }

  async prepare(input: {
    readonly botId: string;
    readonly runId: string;
    readonly cwd: string;
    readonly branch?: string | undefined;
  }): Promise<PreparedWorktree> {
    if (!this.#stateDirectory) return { runCwd: input.cwd };
    return prepareIsolatedWorktree({ ...input, stateDirectory: this.#stateDirectory });
  }

  track(terminalKey: string, entry: ActiveWorktreeEntry): void {
    this.#byTerminal.set(terminalKey, entry);
    let set = this.#byBot.get(entry.botId);
    if (!set) {
      set = new Set();
      this.#byBot.set(entry.botId, set);
    }
    set.add(entry);
  }

  async release(terminalKey: string): Promise<void> {
    const entry = this.#byTerminal.get(terminalKey);
    if (!entry) return;
    this.#byTerminal.delete(terminalKey);
    this.#byBot.get(entry.botId)?.delete(entry);
    await removeIsolatedWorktree(entry);
  }

  async cleanupBot(botId: string): Promise<void> {
    const entries = this.#byBot.get(botId);
    if (entries) {
      this.#byBot.delete(botId);
      for (const [key, entry] of this.#byTerminal) {
        if (entry.botId === botId) this.#byTerminal.delete(key);
      }
      await Promise.allSettled([...entries].map((entry) => removeIsolatedWorktree(entry)));
    }
    if (this.#stateDirectory) {
      rmSync(join(this.#stateDirectory, "bot-worktrees", sanitizePathSegment(botId)), {
        recursive: true,
        force: true,
      });
    }
  }
}
