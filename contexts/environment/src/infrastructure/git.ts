import { execFile } from "node:child_process";

// Single entrypoint for invoking git on the Environment side (ADR-0009 & ADR-0038):
// run directly via execFile without a shell, always pass hardening overrides, strip inherited GIT_*
// env vars, enforce a timeout, and restrict read-only callers to an explicit subcommand allowlist.

/** Overrides passed on every invocation: repo `.git/config` is controlled by the repo author, so block fsmonitor, hooks, external diff, and pager execution. */
export const GIT_HARDENING: readonly string[] = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "diff.external=",
  "-c",
  "core.pager=cat",
];

/** Safe environment overrides for remote `machine.exec` git invocations where host env cannot be stripped. */
export const GIT_HARDENING_ENV: Readonly<Record<string, string>> = {
  GIT_OPTIONAL_LOCKS: "0",
  GIT_TERMINAL_PROMPT: "0",
  GIT_PAGER: "cat",
};

/** Allowlisted read-only git subcommands accepted by the hardened read-only runner (`worktree` is further restricted to `worktree list`). */
export const READ_ONLY_GIT_SUBCOMMANDS: readonly string[] = [
  "rev-parse",
  "rev-list",
  "status",
  "diff",
  "ls-files",
  "check-ignore",
  "check-ref-format",
  "symbolic-ref",
  "show-ref",
  "worktree",
];

const READ_ONLY_SUBCOMMAND_SET: ReadonlySet<string> = new Set(READ_ONLY_GIT_SUBCOMMANDS);
const SYMBOLIC_REF_ALLOWED_FLAGS: ReadonlySet<string> = new Set([
  "-q",
  "--quiet",
  "--short",
  "--no-recurse",
]);

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_BUFFER_BYTES = 1024 * 1024;

export type HardenedGitArgsResult =
  | { readonly ok: true; readonly args: readonly string[] }
  | { readonly ok: false; readonly subcommand: string };

export interface ReadOnlyGitRunnerOptions {
  /** Path to git executable; defaults to resolving `git` on PATH. */
  readonly git?: string | undefined;
  /** Default timeout per invocation in milliseconds; defaults to `5_000`. */
  readonly timeoutMs?: number | undefined;
  /** Default stdout/stderr buffer cap in bytes; defaults to `1 MiB`. */
  readonly maxBuffer?: number | undefined;
}

export interface ReadOnlyGitRunOptions {
  readonly timeoutMs?: number | undefined;
  readonly maxBuffer?: number | undefined;
  readonly stdin?: string | Buffer | undefined;
  readonly signal?: AbortSignal | undefined;
}

export type ReadOnlyGitResult =
  | { readonly ok: true; readonly stdout: string }
  | { readonly ok: false; readonly reason: "timeout" }
  | { readonly ok: false; readonly reason: "aborted" }
  | { readonly ok: false; readonly reason: "disallowed"; readonly subcommand: string }
  | {
      readonly ok: false;
      readonly reason: "failed";
      readonly exitCode: number | null;
      readonly stderr: string;
    };

export interface ReadOnlyGitRunner {
  /**
   * Run an allowlisted read-only git subcommand with ADR-0009 hardening in `cwd`.
   * Never throws; distinguishes timeout, abort, disallowed subcommand, and command failure.
   */
  run(
    args: readonly string[],
    cwd: string,
    options?: ReadOnlyGitRunOptions,
  ): Promise<ReadOnlyGitResult>;
}

/** Write-capable runner interface reserved strictly for `worktree-add.ts`. */
export interface GitRunner {
  /** Run `git <hardening> <args>` in cwd; returns stdout on success, or undefined on failure or timeout. */
  run(args: readonly string[], cwd: string, timeoutMs?: number): Promise<string | undefined>;
}

/** Strip inherited `GIT_*` variables (which could redirect commands to another repo or enable tracing) and add non-interactive read-only flags. */
export function gitEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith("GIT_")) env[key] = value;
  env.LC_ALL = "C";
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

function validateAndHardenDiffArgs(rest: readonly string[]): readonly string[] | undefined {
  let hasNoExtDiff = false;
  let hasNoTextconv = false;
  for (const arg of rest) {
    if (arg === "--") break;
    if (
      arg === "--ext-diff" ||
      arg === "--textconv" ||
      arg === "--output" ||
      arg.startsWith("--output=")
    ) {
      return undefined;
    }
    if (arg === "--no-ext-diff") hasNoExtDiff = true;
    if (arg === "--no-textconv") hasNoTextconv = true;
  }
  const injected: string[] = [];
  if (!hasNoExtDiff) injected.push("--no-ext-diff");
  if (!hasNoTextconv) injected.push("--no-textconv");
  return [...injected, ...rest];
}

function isReadOnlySymbolicRefArgs(rest: readonly string[]): boolean {
  let positionalCount = 0;
  let afterDoubleDash = false;
  for (const arg of rest) {
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-")) {
      if (!SYMBOLIC_REF_ALLOWED_FLAGS.has(arg)) return false;
      continue;
    }
    positionalCount += 1;
    if (positionalCount > 1) return false;
  }
  return positionalCount === 1;
}

/**
 * Validate `args` against the read-only subcommand allowlist and prepend `GIT_HARDENING` overrides.
 * Rejects leading global flags (except `--no-optional-locks`) so callers cannot override hardening via `-c`, `-C`, or `--git-dir`.
 * For `diff`, automatically injects `--no-ext-diff --no-textconv` and blocks `--ext-diff`, `--textconv`, and `--output`.
 */
export function buildHardenedReadOnlyGitArgs(args: readonly string[]): HardenedGitArgsResult {
  const leading: string[] = [];
  let index = 0;
  while (index < args.length && args[index] === "--no-optional-locks") {
    leading.push("--no-optional-locks");
    index += 1;
  }

  const subcommand = args[index];
  if (!subcommand || subcommand.startsWith("-") || !READ_ONLY_SUBCOMMAND_SET.has(subcommand)) {
    return { ok: false, subcommand: subcommand ?? "" };
  }

  const rest = args.slice(index + 1);
  if (subcommand === "worktree") {
    const action = rest[0];
    if (action !== "list") {
      return { ok: false, subcommand: action ? `worktree ${action}` : "worktree" };
    }
  } else if (subcommand === "symbolic-ref") {
    if (!isReadOnlySymbolicRefArgs(rest)) {
      return { ok: false, subcommand };
    }
  } else if (subcommand === "diff") {
    const hardenedDiffRest = validateAndHardenDiffArgs(rest);
    if (!hardenedDiffRest) {
      return { ok: false, subcommand };
    }
    return { ok: true, args: [...GIT_HARDENING, ...leading, "diff", ...hardenedDiffRest] };
  }

  return { ok: true, args: [...GIT_HARDENING, ...leading, subcommand, ...rest] };
}

/** Create a hardened read-only git runner enforcing the ADR-0009/ADR-0038 flags, allowlist, timeouts, and cancellation. */
export function createReadOnlyGitRunner(options: ReadOnlyGitRunnerOptions = {}): ReadOnlyGitRunner {
  const git = options.git ?? "git";
  const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const defaultMaxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER_BYTES;

  return {
    run(args, cwd, runOptions = {}): Promise<ReadOnlyGitResult> {
      const built = buildHardenedReadOnlyGitArgs(args);
      if (!built.ok) {
        return Promise.resolve({
          ok: false,
          reason: "disallowed",
          subcommand: built.subcommand,
        });
      }

      const signal = runOptions.signal;
      if (signal?.aborted) {
        return Promise.resolve({ ok: false, reason: "aborted" });
      }

      const timeoutMs = runOptions.timeoutMs ?? defaultTimeoutMs;
      const maxBuffer = runOptions.maxBuffer ?? defaultMaxBuffer;
      const env = gitEnvironment();

      return new Promise((done) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;

        const finish = (result: ReadOnlyGitResult): void => {
          if (settled) return;
          settled = true;
          if (timer !== undefined) clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          done(result);
        };

        // Run directly with execFile without a shell; manage timeout and abort explicitly so results are distinguishable.
        const child = execFile(
          git,
          [...built.args],
          {
            cwd,
            env,
            killSignal: "SIGKILL",
            maxBuffer,
            windowsHide: true,
            encoding: "utf8",
          },
          (error, stdout, stderr) => {
            if (error) {
              const exitCode = typeof error.code === "number" ? error.code : null;
              finish({
                ok: false,
                reason: "failed",
                exitCode,
                stderr: stderr || error.message,
              });
              return;
            }
            finish({ ok: true, stdout });
          },
        );

        const terminate = (reason: "timeout" | "aborted"): void => {
          child.kill("SIGKILL");
          child.stdin?.destroy();
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish({ ok: false, reason });
        };

        const onAbort = () => {
          terminate("aborted");
        };

        timer =
          timeoutMs > 0
            ? setTimeout(() => {
                terminate("timeout");
              }, timeoutMs)
            : undefined;

        signal?.addEventListener("abort", onAbort, { once: true });

        // Ignore EPIPE when git exits before consuming stdin.
        child.stdin?.on("error", () => {
          // Non-fatal: child exited before stdin finished writing; execFile callback reports the exit status.
        });
        if (runOptions.stdin !== undefined) {
          child.stdin?.end(runOptions.stdin);
        } else {
          // Close stdin immediately so unexpected prompts get EOF instead of hanging until timeout.
          child.stdin?.end();
        }
      });
    },
  };
}

/** Internal write-capable hardened runner used solely by `worktree-add.ts` (never exported as a general-purpose runner). */
export function createHardenedWriteGitRunner(git: string, timeoutMs: number): GitRunner {
  const env = gitEnvironment();
  return {
    run: (args, cwd, timeout = timeoutMs) =>
      new Promise((done) => {
        const child = execFile(
          git,
          [...GIT_HARDENING, ...args],
          {
            cwd,
            env,
            timeout,
            killSignal: "SIGKILL",
            maxBuffer: DEFAULT_MAX_BUFFER_BYTES,
            windowsHide: true,
            encoding: "utf8",
          },
          (error, stdout) => done(error ? undefined : stdout),
        );
        child.stdin?.end();
      }),
  };
}

/** Adapt Git command outcomes into checkout and branch facts for both local and remote runners. */
export function gitWorktreeReader(
  read: (args: readonly string[], cwd: string) => Promise<ReadOnlyGitResult>,
) {
  return {
    async checkout(cwd: string): Promise<string | undefined> {
      const result = await read(["rev-parse", "--show-toplevel"], cwd);
      if (result.ok) return result.stdout.replace(/\n$/, "");
      // Git uses the same exit status for unrelated fatal errors. Both runners pin the locale.
      if (
        result.reason === "failed" &&
        result.exitCode === 128 &&
        /^(fatal: not a git repository|fatal: this operation must be run in a work tree)\b/.test(
          result.stderr,
        )
      )
        return undefined;
      throw new Error("Git could not read the checkout.");
    },
    async commonDirectory(cwd: string): Promise<string> {
      const result = await read(["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd);
      if (result.ok) return result.stdout.replace(/\n$/, "");
      throw new Error("Git could not read the repository.");
    },
    async validBranch(branch: string, cwd: string): Promise<boolean> {
      const result = await read(["check-ref-format", "--branch", branch], cwd);
      if (result.ok) return result.stdout.replace(/\n$/, "") === branch;
      if (result.reason === "failed" && result.exitCode === 128) return false;
      throw new Error("Git could not verify the branch name.");
    },
    async hasLocalBranch(branch: string, cwd: string): Promise<boolean> {
      const result = await read(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], cwd);
      if (result.ok) return true;
      if (result.reason === "failed" && result.exitCode === 1) return false;
      throw new Error("Git could not read local branches.");
    },
  };
}
