import type { TerminalReference } from "@sigo/terminals/contract";

import {
  type FilesDirEntry,
  type FilesFileReadPurpose,
  type FilesRootInfo,
  type FilesTerminalPathTarget,
  type FilesTerminalResolveMode,
} from "../contract.ts";
import type { MachineTargetResolver } from "./machine-worktree-source.ts";
import type {
  ResolvedWorktreeRoot,
  WorktreeDiffResult,
  WorktreeReadFileResult,
  WorktreeSource,
} from "./worktree-source.ts";

// Public Files reader interfaces (ADR-0038).

export interface TerminalLocation {
  readonly cwd: string;
  readonly isRemoteMachine: boolean;
  /** Permanent core id of the remote `hc machine` target when `isRemoteMachine` is true. */
  readonly machineId?: string | undefined;
  /** Local core's alias for the remote `hc machine` target when `isRemoteMachine` is true. */
  readonly machineName?: string | undefined;
}

export type ResolveTerminalLocation = (
  reference: TerminalReference,
  signal: AbortSignal,
) => Promise<TerminalLocation | undefined>;

export interface FileTargetLocation {
  readonly isRemoteMachine: boolean;
  /** Permanent core id of the remote `hc machine` target when `isRemoteMachine` is true. */
  readonly machineId?: string | undefined;
  /** Local core's alias for the remote `hc machine` target when `isRemoteMachine` is true. */
  readonly machineName?: string | undefined;
}

export interface FilesRootOpenFileTarget {
  readonly environmentId: string;
  readonly coreId: string;
  readonly path: string;
}

export interface FilesRootOpenSpaceTarget {
  readonly environmentId: string;
  readonly coreId: string;
  readonly spaceId: string;
}

export type ResolveSpaceLocation = (
  target: FilesRootOpenSpaceTarget,
  signal: AbortSignal,
) => Promise<TerminalLocation | undefined>;

export interface FilesRootForFileResult {
  readonly root: FilesRootInfo;
  readonly relativePath: string;
}

export type FilesTerminalResolveResult =
  | { readonly found: false }
  | {
      readonly found: true;
      readonly root?: FilesRootInfo | undefined;
      readonly relativePath?: string | undefined;
      readonly matchedLiteral?: boolean | undefined;
    };

export type ResolveFileTarget = (
  target: Pick<FilesRootOpenFileTarget, "environmentId" | "coreId">,
  signal: AbortSignal,
) => Promise<FileTargetLocation | undefined>;

/**
 * Authorization provenance for `root.open_file`:
 * - `"layout"`: path is explicitly pinned in an active `LayoutSnapshot` `{ file: { path } }` block on that core.
 * - `"terminal_root"`: path lies inside an authorized live terminal's Files root on that core.
 */
export type FilePanePathAuthorization = "layout" | "terminal_root";

export type AuthorizeFilePanePath = (
  target: FilesRootOpenFileTarget,
  signal: AbortSignal,
) => Promise<FilePanePathAuthorization | undefined>;

export interface FilesReaderOptions {
  readonly source: WorktreeSource;
  /** Optional resolver returning a `WorktreeSource` for remote `hc machine` terminals (SIGO-427). */
  readonly resolveMachineSource?: ((machineId: string) => WorktreeSource | undefined) | undefined;
  /** Optional resolver returning a connected `CoreMachineTarget` for remote terminal path resolution (SIGO-429). */
  readonly resolveMachine?: MachineTargetResolver | undefined;
  readonly resolveTerminal: ResolveTerminalLocation;
  /** Optional resolver mapping `(environmentId, coreId)` to local vs remote machine target for File panes (SIGO-432). */
  readonly resolveFileTarget?: ResolveFileTarget | undefined;
  /** Server-side authorization check for `root.open_file` (must verify active LayoutSnapshot file block or live terminal root). */
  readonly authorizeFilePanePath?: AuthorizeFilePanePath | undefined;
  /** Optional resolver mapping a Space (its Space repository) to a directory on the target core for empty tabs (SIGO-606). */
  readonly resolveSpace?: ResolveSpaceLocation | undefined;
  readonly maxDirEntries?: number | undefined;
  readonly maxChainDepth?: number | undefined;
  readonly rootOpenDeadlineMs?: number | undefined;
  readonly terminalResolveDeadlineMs?: number | undefined;
  readonly dirListDeadlineMs?: number | undefined;
  readonly fileReadDeadlineMs?: number | undefined;
  readonly fileDiffDeadlineMs?: number | undefined;
}

export interface FilesReadFileOptions {
  readonly maxBytes?: number | undefined;
  readonly purpose?: FilesFileReadPurpose | undefined;
}

export interface FilesDirListResult {
  readonly root: string;
  readonly path: string;
  readonly entries: readonly FilesDirEntry[];
  readonly truncated: boolean;
}

export interface ManagedFilesRoot {
  readonly info: FilesRootInfo;
  readonly resolved: ResolvedWorktreeRoot;
  /**
   * When set, this handle is scoped strictly to a single pinned non-repo LayoutSnapshot file:
   * `dir.list`, `search`, and reads of any sibling path are refused with `outside_root`.
   */
  readonly scopedFilePath?: string | undefined;
}

export interface FilesReader {
  openRoot(reference: TerminalReference, signal: AbortSignal): Promise<FilesRootInfo>;
  openRootForFile?(
    target: FilesRootOpenFileTarget,
    signal: AbortSignal,
  ): Promise<FilesRootForFileResult>;
  openRootForSpace?(target: FilesRootOpenSpaceTarget, signal: AbortSignal): Promise<FilesRootInfo>;
  resolveTerminalPath?(
    reference: TerminalReference,
    target: FilesTerminalPathTarget,
    mode: FilesTerminalResolveMode,
    signal: AbortSignal,
  ): Promise<FilesTerminalResolveResult>;
  listDir(
    rootHandle: string,
    relativePath: string,
    signal: AbortSignal,
  ): Promise<FilesDirListResult>;
  readFile(
    rootHandle: string,
    relativePath: string,
    options: FilesReadFileOptions,
    signal: AbortSignal,
  ): Promise<WorktreeReadFileResult>;
  readDiff(
    rootHandle: string,
    relativePath: string,
    signal: AbortSignal,
  ): Promise<WorktreeDiffResult>;
  /** Look up an already-opened opaque root handle (used by Stage 3 file.read / status / watch services). */
  getRoot(rootHandle: string): ManagedFilesRoot | undefined;
}
