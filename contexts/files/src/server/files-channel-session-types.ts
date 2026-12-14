import type { FilesChannelEndReason, FilesResponseHeader } from "../contract.ts";
import type { FilesAgentWriteTracker } from "./files-agent-write-tracker.ts";
import type { FilesChangesTracker } from "./files-changes-tracker.ts";
import type { FilesPathIndex } from "./files-path-index.ts";
import type { FilesReader } from "./files-reader.ts";
import type { FilesReplayStreams, FilesReplaySubscription } from "./files-replay.ts";
import type { FilesWatcher } from "./local-worktree-watcher.ts";
import type { RemoteFilesPoller } from "./remote-worktree-poller.ts";

// Shared files channel session types (ADR-0038, SIGO-420).

export interface FilesChannelTransport {
  /** Send an encoded binary frame and return current pending writable bytes. */
  send(bytes: Uint8Array): number;
  /** Resolves when pending bytes drain (or connection closes). */
  drained(): Promise<void>;
  /** Close the underlying transport after the final `end` frame is sent. */
  close(reason: FilesChannelEndReason): void;
}

export interface FilesChannelSessionOptions {
  readonly reader: FilesReader;
  readonly replay?:
    | { streams: FilesReplayStreams; scope: string; retainOnInterruption?: () => boolean }
    | undefined;
  readonly watcher?: FilesWatcher | undefined;
  readonly changesTracker?: FilesChangesTracker | undefined;
  readonly remotePoller?: RemoteFilesPoller | undefined;
  readonly pathIndex?: FilesPathIndex | undefined;
  readonly agentWriteTracker?: FilesAgentWriteTracker | undefined;
  readonly transport: FilesChannelTransport;
  readonly maxConcurrentOps?: number | undefined;
  readonly maxActiveWatches?: number | undefined;
  readonly maxActiveChanges?: number | undefined;
  readonly onClose?: (() => void) | undefined;
}

export interface FilesChannelSession {
  start(): void;
  receive(bytes: Uint8Array): void;
  end(reason: FilesChannelEndReason): void;
  close(): void;
}

export interface FilesChannelState {
  readonly options: FilesChannelSessionOptions;
  readonly maxConcurrentOps: number;
  readonly maxActiveWatches: number;
  readonly maxActiveChanges: number;
  readonly activeOps: Map<number, AbortController>;
  readonly activeWatches: Map<
    number,
    { readonly abort: AbortController; unsubscribe: (() => void) | undefined }
  >;
  readonly activeChanges: Map<
    number,
    { readonly abort: AbortController; readonly unsubscribe: () => void }
  >;
  readonly resumable: Map<number, FilesReplaySubscription>;
  readonly openPaths: Map<string, readonly string[]>;
  readonly sessionClientId: symbol;
  isEnded(): boolean;
  isClientVisible(): boolean;
  sendFrame(header: FilesResponseHeader, payload?: Uint8Array): number;
}
