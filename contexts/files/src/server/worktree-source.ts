import type {
  FilesDiffHunk,
  FilesDirEntry,
  FilesErrorCode,
  FilesFileDiffMeta,
  FilesFileReadMeta,
  FilesFileReadPurpose,
} from "../contract.ts";

// WorktreeSource port and domain errors for server-side read-only worktree access (ADR-0038).

export class FilesServiceError extends Error {
  readonly code: FilesErrorCode;

  constructor(code: FilesErrorCode, message: string) {
    super(message);
    this.name = "FilesServiceError";
    this.code = code;
  }
}

export interface ResolvedWorktreeRoot {
  /** Canonical filesystem path on the Environment host or remote machine (never exposed as a client handle). */
  readonly rootPath: string;
  readonly name: string;
  readonly kind: "git" | "directory";
  readonly branch: string | null;
  readonly isRemoteMachine: boolean;
  /** Permanent core id of the remote `hc machine` target when `isRemoteMachine` is true. */
  readonly machineId?: string | undefined;
  /** Local core's alias for the remote `hc machine` target when `isRemoteMachine` is true. */
  readonly machineName?: string | undefined;
  /** Target OS family for remote machines (`"posix"` or `"windows"`). */
  readonly platform?: "posix" | "windows" | undefined;
}

/** Unique identity key for a worktree root so identical paths across local and remote machines never collide. */
export function canonicalWorktreeRootKey(root: ResolvedWorktreeRoot): string {
  if (!root.isRemoteMachine) {
    return `local\0${root.rootPath}`;
  }
  return `machine:${root.machineId ?? root.machineName ?? "remote"}\0${root.rootPath}`;
}

export interface WorktreeListOptions {
  readonly maxEntries: number;
  readonly maxChainDepth: number;
  readonly signal: AbortSignal;
}

export interface WorktreeListResult {
  readonly entries: readonly FilesDirEntry[];
  readonly truncated: boolean;
}

export interface WorktreeReadFileOptions {
  readonly rootHandle: string;
  readonly revision: number;
  readonly maxBytes?: number | undefined;
  readonly purpose?: FilesFileReadPurpose | undefined;
  readonly signal: AbortSignal;
}

export interface WorktreeReadFileResult {
  readonly meta: FilesFileReadMeta;
  readonly partial: boolean;
  readonly chunks: AsyncIterable<Uint8Array>;
}

export interface WorktreeDiffOptions {
  readonly rootHandle: string;
  readonly revision: number;
  readonly signal: AbortSignal;
}

export interface WorktreeDiffResult {
  readonly meta: FilesFileDiffMeta;
  readonly hunks: readonly FilesDiffHunk[];
}

/**
 * Port for reading a worktree on the Environment host (LocalWorktreeSource) or a remote
 * `hc machine` target (MachineWorktreeSource). `FilesReader` enforces opaque handles, path safety,
 * limits, and deadlines above this port.
 */
export interface WorktreeSource {
  resolveRoot(cwd: string, signal: AbortSignal): Promise<ResolvedWorktreeRoot>;
  listDir(
    root: ResolvedWorktreeRoot,
    relativePath: string,
    options: WorktreeListOptions,
  ): Promise<WorktreeListResult>;
  readFile?(
    root: ResolvedWorktreeRoot,
    relativePath: string,
    options: WorktreeReadFileOptions,
  ): Promise<WorktreeReadFileResult>;
  readDiff?(
    root: ResolvedWorktreeRoot,
    relativePath: string,
    options: WorktreeDiffOptions,
  ): Promise<WorktreeDiffResult>;
}
