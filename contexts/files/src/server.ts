export {
  classifyFileBytes,
  countTextLines,
  readLocalFile,
  type FileClassification,
} from "./server/file-classification.ts";
export {
  createFilesAgentWriteTracker,
  isTerminalCwdInsideRoot,
  type ActiveAgentTerminal,
  type FilesAgentWriteListener,
  type FilesAgentWriteSubscription,
  type FilesAgentWriteTracker,
  type FilesAgentWriteTrackerOptions,
  type ResolveActiveAgentTerminals,
} from "./server/files-agent-write-tracker.ts";
export {
  createFilesChangesTracker,
  type FilesChangesListener,
  type FilesChangesSubscription,
  type FilesChangesTracker,
  type FilesChangesTrackerOptions,
} from "./server/files-changes-tracker.ts";
export {
  createFilesChannelSession,
  type FilesChannelSession,
  type FilesChannelSessionOptions,
  type FilesChannelTransport,
} from "./server/files-channel-session.ts";
export {
  createFilesPathIndex,
  matchIndexedPath,
  type FilesPathIndex,
  type FilesPathIndexOptions,
  type FilesPathSearchOptions,
  type FilesSearchChunkData,
  type IndexedPathEntry,
} from "./server/files-path-index.ts";
export {
  createFilesReader,
  type AuthorizeFilePanePath,
  type FilePanePathAuthorization,
  type FilesDirListResult,
  type FilesReader,
  type FilesReaderOptions,
  type FilesReadFileOptions,
  type FilesRootForFileResult,
  type FilesRootOpenFileTarget,
  type FilesRootOpenSpaceTarget,
  type FilesTerminalResolveResult,
  type FileTargetLocation,
  type ManagedFilesRoot,
  type ResolveFileTarget,
  type ResolveSpaceLocation,
  type ResolveTerminalLocation,
  type TerminalLocation,
} from "./server/files-reader.ts";
export {
  computeWorkingTreeChanges,
  parseDiffNumstat,
  parsePorcelainV2Status,
  type ComputeWorkingTreeChangesOptions,
  type ComputeWorkingTreeChangesResult,
  type ParsedNumstatEntry,
  type ParsedStatusEntry,
} from "./server/git-changes.ts";
export {
  buildFileDiffMeta,
  computeLocalFileDiff,
  parseUnifiedDiff,
  runHardenedFileDiff,
  synthesizeUntrackedDiff,
  type ParsedUnifiedDiff,
  type SynthesizedUntrackedDiff,
} from "./server/git-diff.ts";
export {
  createLocalWorktreeSource,
  type LocalWorktreeSourceOptions,
} from "./server/local-worktree-source.ts";
export {
  createLocalFilesWatcher,
  type FilesRootWatchSubscription,
  type FilesWatcher,
  type FilesWatchListener,
  type FilesWatchNotification,
  type LocalFilesWatcherOptions,
} from "./server/local-worktree-watcher.ts";
export {
  createMachineGitRunner,
  createMachineWorktreeSource,
  isMachineUnavailableError,
  isWindowsRemotePath,
  type MachineGitRunnerOptions,
  type MachineTargetResolver,
  type MachineWorktreeSourceOptions,
} from "./server/machine-worktree-source.ts";
export {
  createRemoteFilesPoller,
  type RemoteFilesPoller,
  type RemoteFilesPollerOptions,
  type RemotePollerClientId,
} from "./server/remote-worktree-poller.ts";
export {
  canonicalWorktreeRootKey,
  FilesServiceError,
  type ResolvedWorktreeRoot,
  type WorktreeDiffOptions,
  type WorktreeDiffResult,
  type WorktreeListOptions,
  type WorktreeListResult,
  type WorktreeReadFileOptions,
  type WorktreeReadFileResult,
  type WorktreeSource,
} from "./server/worktree-source.ts";

export { FilesReplayStreams } from "./server/files-replay.ts";
