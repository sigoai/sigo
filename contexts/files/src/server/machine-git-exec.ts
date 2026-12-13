import {
  buildHardenedReadOnlyGitArgs,
  CoreIdentityChangedError,
  CoreRpcError,
  CoreSessionError,
  GIT_HARDENING_ENV,
  type CoreMachineTarget,
  type ReadOnlyGitResult,
  type ReadOnlyGitRunner,
} from "@sigo/environment/server";

import { FilesServiceError } from "./worktree-source.ts";

// Hardened remote git execution and machine availability mapping (ADR-0038, SIGO-427).

export const DEFAULT_EXEC_TIMEOUT_SECONDS = 10;

export type MachineTargetResolver = (
  machineId: string,
  signal: AbortSignal,
) => Promise<CoreMachineTarget | undefined>;

export interface MachineGitRunnerOptions {
  readonly timeoutSeconds?: number | undefined;
}

export function checkAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new FilesServiceError("cancelled", "Operation cancelled.");
  }
}

export function isMachineUnavailableError(error: unknown): boolean {
  if (error instanceof CoreIdentityChangedError || error instanceof CoreSessionError) {
    return true;
  }
  if (error instanceof CoreRpcError) {
    return (
      error.kind === "machine_unknown" ||
      error.kind === "unavailable" ||
      error.kind === "needs_update"
    );
  }
  return false;
}

/**
 * Create a `ReadOnlyGitRunner` backed by `CoreMachineTarget.exec` and hardened via `buildHardenedReadOnlyGitArgs`.
 * Shared by `MachineWorktreeSource` and `RemoteFilesPoller`.
 */
export function createMachineGitRunner(
  machine: CoreMachineTarget,
  options: MachineGitRunnerOptions = {},
): ReadOnlyGitRunner {
  const defaultTimeoutSeconds = options.timeoutSeconds ?? DEFAULT_EXEC_TIMEOUT_SECONDS;

  return {
    async run(args, cwd, runOptions = {}): Promise<ReadOnlyGitResult> {
      const built = buildHardenedReadOnlyGitArgs(args);
      if (!built.ok) {
        return { ok: false, reason: "disallowed", subcommand: built.subcommand };
      }
      const signal = runOptions.signal;
      if (signal?.aborted) {
        return { ok: false, reason: "aborted" };
      }
      if (machine.state !== "connected") {
        return { ok: false, reason: "failed", exitCode: null, stderr: "machine_unavailable" };
      }
      const timeoutSeconds =
        runOptions.timeoutMs !== undefined
          ? Math.max(1, Math.ceil(runOptions.timeoutMs / 1000))
          : defaultTimeoutSeconds;
      const opSignal = signal ?? new AbortController().signal;

      try {
        const result = await machine.exec(
          {
            argv: ["git", ...built.args],
            cwd,
            env: GIT_HARDENING_ENV,
            ...(runOptions.stdin !== undefined && { input: runOptions.stdin }),
            timeoutSeconds,
          },
          opSignal,
        );
        if (signal?.aborted) {
          return { ok: false, reason: "aborted" };
        }
        if (result.timedOut) {
          return { ok: false, reason: "timeout" };
        }
        if (result.truncated) {
          return { ok: false, reason: "failed", exitCode: result.code, stderr: "truncated" };
        }
        if (result.code !== 0) {
          return {
            ok: false,
            reason: "failed",
            exitCode: result.code,
            stderr: result.stderr.toString("utf8"),
          };
        }
        return { ok: true, stdout: result.stdout.toString("utf8") };
      } catch (error) {
        if (signal?.aborted) {
          return { ok: false, reason: "aborted" };
        }
        const stderr = error instanceof Error ? error.message : "machine_exec_failed";
        return { ok: false, reason: "failed", exitCode: null, stderr };
      }
    },
  };
}

export async function execHardenedGitOrThrow(
  machine: CoreMachineTarget,
  args: readonly string[],
  cwd: string,
  signal: AbortSignal,
  options: {
    readonly stdin?: string | undefined;
    readonly timeoutSeconds?: number | undefined;
  } = {},
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  checkAborted(signal);
  const built = buildHardenedReadOnlyGitArgs(args);
  if (!built.ok) {
    throw new FilesServiceError("internal_error", `Disallowed git subcommand: ${built.subcommand}`);
  }
  const timeoutSeconds = options.timeoutSeconds ?? DEFAULT_EXEC_TIMEOUT_SECONDS;
  try {
    const result = await machine.exec(
      {
        argv: ["git", ...built.args],
        cwd,
        env: GIT_HARDENING_ENV,
        ...(options.stdin !== undefined && { input: options.stdin }),
        timeoutSeconds,
      },
      signal,
    );
    checkAborted(signal);
    if (result.timedOut) {
      throw new FilesServiceError("timeout", "Remote git command timed out.");
    }
    if (result.truncated) {
      throw new FilesServiceError("unavailable", "Remote git output exceeded maximum buffer.");
    }
    return {
      code: result.code,
      stdout: result.stdout.toString("utf8"),
      stderr: result.stderr.toString("utf8"),
    };
  } catch (error) {
    checkAborted(signal);
    if (error instanceof FilesServiceError) throw error;
    if (isMachineUnavailableError(error)) {
      throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
    }
    throw new FilesServiceError("unavailable", "Failed to execute git on remote machine.");
  }
}

export async function requireConnectedMachine(
  resolveMachine: MachineTargetResolver,
  machineId: string,
  signal: AbortSignal,
): Promise<CoreMachineTarget> {
  checkAborted(signal);
  let machine: CoreMachineTarget | undefined;
  try {
    machine = await resolveMachine(machineId, signal);
  } catch (error) {
    checkAborted(signal);
    if (error instanceof FilesServiceError) throw error;
    throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
  }
  if (!machine || machine.state !== "connected") {
    throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
  }
  return machine;
}
