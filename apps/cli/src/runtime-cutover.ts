import { spawn } from "node:child_process";
import { rename, symlink } from "node:fs/promises";
import { basename, join } from "node:path";

import { INTERNAL_CUTOVER_ARGUMENT } from "./internal-arguments.ts";

export { INTERNAL_CUTOVER_ARGUMENT };

/** Atomically replace `destination` symlink with `target` using a unique temporary link inside `scratch`. */
export async function swapSymlink(
  scratch: string,
  target: string,
  destination: string,
): Promise<void> {
  const swap = join(scratch, `link-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
  await symlink(target, swap);
  await rename(swap, destination);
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
  await swapSymlink(options.scratch, options.target, current);
  try {
    await options.restartAndConfirm(candidateVersion);
    return true;
  } catch (error) {
    if (options.previous) {
      await swapSymlink(options.scratch, options.previous, current);
      const previousVersion = basename(options.previous);
      await options.restartAndConfirm(previousVersion).catch(() => undefined);
    }
    throw error;
  }
}

/**
 * Spawn a detached cutover helper after download, signature verification, and copy-based migration
 * rehearsal have already succeeded in the Host daemon process. The helper survives stopping the
 * serving Host daemon PID and rolls back automatically if the candidate fails to serve.
 */
export function spawnDetachedRuntimeCutover(
  executable: string,
  targetVersion: string,
  previousTarget: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const args = [
    INTERNAL_CUTOVER_ARGUMENT,
    targetVersion,
    ...(previousTarget ? [previousTarget] : []),
  ];
  const child = spawn(executable, args, {
    detached: true,
    stdio: "ignore",
    env,
  });
  child.unref();
}
