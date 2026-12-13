import type { FilesChangeEntry, FilesChangesSnapshot } from "../contract.ts";
import type { FilesChangesListener, FilesChangesSubscription } from "./files-changes-tracker.ts";
import type { ManagedFilesRoot } from "./files-reader.ts";
import type { FilesRootWatchSubscription, FilesWatchListener } from "./local-worktree-watcher.ts";
import type { MachineTargetResolver } from "./machine-worktree-source.ts";

// Shared remote Files poller types (ADR-0038, SIGO-427).

export type RemotePollerClientId = symbol | object | string;

export interface RemoteFilesPollerOptions {
  readonly resolveMachine: MachineTargetResolver;
  /** Poll interval in milliseconds (defaults to `FILES_REMOTE_POLL_INTERVAL_MS` = 2,000 ms). */
  readonly pollIntervalMs?: number | undefined;
  readonly deadlineMs?: number | undefined;
  readonly maxEntries?: number | undefined;
}

export interface RemoteFilesPoller {
  watch(
    clientId: RemotePollerClientId,
    root: ManagedFilesRoot,
    listener: FilesWatchListener,
    initialVisible: boolean,
    signal: AbortSignal,
  ): FilesRootWatchSubscription;
  observeChanges(
    clientId: RemotePollerClientId,
    root: ManagedFilesRoot,
    listener: FilesChangesListener,
    initialVisible: boolean,
    signal: AbortSignal,
  ): FilesChangesSubscription;
  setClientVisibility(clientId: RemotePollerClientId, visible: boolean): void;
  setClientOpenFiles(
    clientId: RemotePollerClientId,
    rootHandle: string,
    paths: readonly string[],
  ): void;
  detachClient(clientId: RemotePollerClientId): void;
  /** Passive server observer (e.g. agent write attribution) without retaining polling. */
  onEvent(listener: FilesWatchListener): () => void;
  activeRootCount(): number;
  pollingRootCount(): number;
  closeAll(): void;
}

export interface WatchSubRecord {
  readonly clientId: RemotePollerClientId;
  readonly listener: FilesWatchListener;
}

export interface ChangesSubRecord {
  readonly clientId: RemotePollerClientId;
  readonly listener: FilesChangesListener;
}

export interface ActiveRemoteRoot {
  readonly key: string;
  readonly root: ManagedFilesRoot;
  readonly watchSubs: Set<WatchSubRecord>;
  readonly changesSubs: Set<ChangesSubRecord>;
  readonly openFileFingerprints: Map<string, string>;
  lastSnapshot: FilesChangesSnapshot | undefined;
  lastEntriesByPath: Map<string, FilesChangeEntry>;
  lastBranch: string | null | undefined;
  hasBaseline: boolean;
  seq: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  inFlight: AbortController | undefined;
  disposed: boolean;
}
