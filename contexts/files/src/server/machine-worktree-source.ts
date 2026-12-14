import { computeRemoteDiff } from "./machine-diff.ts";
import { listRemoteDirectory } from "./machine-directory-listing.ts";
import {
  DEFAULT_EXEC_TIMEOUT_SECONDS,
  execHardenedGitOrThrow,
  requireConnectedMachine,
  type MachineTargetResolver,
} from "./machine-git-exec.ts";
import {
  canonicalizeRemotePosixRoot,
  isWindowsRemotePath,
  normalizeRemoteRoot,
  remoteBaseName,
} from "./machine-remote-paths.ts";
import { readRemoteFile } from "./machine-remote-read.ts";
import {
  FilesServiceError,
  type WorktreeDiffOptions,
  type WorktreeDiffResult,
  type WorktreeListOptions,
  type WorktreeListResult,
  type WorktreeReadFileOptions,
  type WorktreeReadFileResult,
  type WorktreeSource,
} from "./worktree-source.ts";

export {
  createMachineGitRunner,
  isMachineUnavailableError,
  type MachineGitRunnerOptions,
  type MachineTargetResolver,
} from "./machine-git-exec.ts";
export { isWindowsRemotePath } from "./machine-remote-paths.ts";

// Remote `hc machine` implementation of `WorktreeSource` (ADR-0038, ADR-0024, SIGO-427):
// - Directory listings and root resolution run hardened read-only git via `machine.exec`.
// - Non-repository roots on remote machines report `remote_machine_unsupported` ("Not available on remote machines").
// - Text reads use core `file.read` (`on: machine.name`), honoring 512 KiB / 2,000-line truncation.
// - Images on POSIX targets use `machine.exec` with argv `["cat", absPath]` (no shell interpolation);
//   Windows remote machines report image preview unavailable.

export interface MachineWorktreeSourceOptions {
  readonly machineId: string;
  readonly resolveMachine: MachineTargetResolver;
  readonly execTimeoutSeconds?: number | undefined;
}

/**
 * Create a `WorktreeSource` backed by a remote `hc machine` target (ADR-0038, SIGO-427).
 * Uses hardened `machine.exec` git commands for root resolution & directory listings,
 * core `file.read` for text, and POSIX argv `cat` for images.
 */
export function createMachineWorktreeSource(options: MachineWorktreeSourceOptions): WorktreeSource {
  const timeoutSeconds = options.execTimeoutSeconds ?? DEFAULT_EXEC_TIMEOUT_SECONDS;

  return {
    async resolveRoot(cwd, signal) {
      const machine = await requireConnectedMachine(
        options.resolveMachine,
        options.machineId,
        signal,
      );
      const topLevel = await execHardenedGitOrThrow(
        machine,
        ["rev-parse", "--show-toplevel"],
        cwd,
        signal,
        { timeoutSeconds },
      );
      if (topLevel.code !== 0 || topLevel.stdout.trim().length === 0) {
        throw new FilesServiceError(
          "remote_machine_unsupported",
          "Not available on remote machines",
        );
      }
      const rawRootPath = normalizeRemoteRoot(topLevel.stdout);
      const platform = isWindowsRemotePath(rawRootPath) ? "windows" : "posix";
      const rootPath =
        platform === "posix"
          ? await canonicalizeRemotePosixRoot(machine, rawRootPath, timeoutSeconds, signal)
          : rawRootPath;

      const branchResult = await execHardenedGitOrThrow(
        machine,
        ["symbolic-ref", "--quiet", "--short", "HEAD"],
        rootPath,
        signal,
        { timeoutSeconds },
      );
      const branch =
        branchResult.code === 0 && branchResult.stdout.trim().length > 0
          ? branchResult.stdout.trim()
          : null;

      return {
        rootPath,
        name: remoteBaseName(rootPath),
        kind: "git",
        branch,
        isRemoteMachine: true,
        machineId: machine.id,
        machineName: machine.name,
        platform,
      };
    },

    async listDir(
      root,
      relativePath,
      listOptions: WorktreeListOptions,
    ): Promise<WorktreeListResult> {
      const machine = await requireConnectedMachine(
        options.resolveMachine,
        root.machineId ?? options.machineId,
        listOptions.signal,
      );
      return listRemoteDirectory(machine, root, relativePath, listOptions, timeoutSeconds);
    },

    async readFile(
      root,
      relativePath,
      readOptions: WorktreeReadFileOptions,
    ): Promise<WorktreeReadFileResult> {
      const machine = await requireConnectedMachine(
        options.resolveMachine,
        root.machineId ?? options.machineId,
        readOptions.signal,
      );
      return readRemoteFile(machine, root, relativePath, readOptions, timeoutSeconds);
    },

    async readDiff(
      root,
      relativePath,
      diffOptions: WorktreeDiffOptions,
    ): Promise<WorktreeDiffResult> {
      const machine = await requireConnectedMachine(
        options.resolveMachine,
        root.machineId ?? options.machineId,
        diffOptions.signal,
      );
      return computeRemoteDiff(machine, root, relativePath, diffOptions, timeoutSeconds);
    },
  };
}
