import { spawn } from "node:child_process";
import { rename, symlink } from "node:fs/promises";
import { basename, join } from "node:path";

async function swapCurrentLink(scratch: string, target: string, current: string): Promise<void> {
  const swap = join(scratch, `current-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
  await symlink(target, swap);
  await rename(swap, current);
}

export interface FullRestartCutoverOptions {
  readonly root: string;
  readonly scratch: string;
  readonly target: string;
  readonly previous: string | undefined;
  readonly restartAndConfirm: (version: string) => Promise<void>;
}

/**
 * Activate a candidate release through a full Host daemon restart (ADR-0067).
 * Switches `current` to the candidate, restarts and verifies the candidate serves, and rolls
 * `current` back to the previous release (restarting it) if candidate activation fails.
 */
export async function activateWithFullRestart(
  options: FullRestartCutoverOptions,
): Promise<boolean> {
  const current = join(options.root, "current");
  const candidateVersion = basename(options.target);
  await swapCurrentLink(options.scratch, options.target, current);
  try {
    await options.restartAndConfirm(candidateVersion);
    return true;
  } catch (error) {
    if (options.previous) {
      await swapCurrentLink(options.scratch, options.previous, current);
      const previousVersion = basename(options.previous);
      await options.restartAndConfirm(previousVersion).catch(() => undefined);
    }
    throw error;
  }
}

/**
 * Spawn a detached `sigo update` process so a remote-triggered full-restart upgrade survives
 * stopping the currently serving Host daemon PID and can roll back automatically on failure.
 */
export function spawnDetachedRuntimeUpdate(
  executable: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const child = spawn(executable, ["update"], {
    detached: true,
    stdio: "ignore",
    env,
  });
  child.unref();
}
