import type { CoreSessions, ReadOnlyGitRunner } from "@sigo/environment/server";
import {
  FILES_CHANNEL_CONTENT_TYPE,
  FILES_CHANNEL_PATH,
  FILES_CHANNEL_PROTOCOL,
  MAX_FILES_FRAME_BYTES,
  type FilesChannelEndReason,
} from "@sigo/files/contract";
import {
  createFilesAgentWriteTracker,
  createFilesChangesTracker,
  createFilesChannelSession,
  createFilesPathIndex,
  createFilesReader,
  createLocalFilesWatcher,
  createLocalWorktreeSource,
  createMachineWorktreeSource,
  createRemoteFilesPoller,
  type FilesAgentWriteTracker,
  type FilesChangesTracker,
  type FilesChannelSession,
  type FilesChannelTransport,
  type FilesPathIndex,
  type FilesReader,
  type FilesWatcher,
  FilesReplayStreams,
  type RemoteFilesPoller,
  type WorktreeSource,
} from "@sigo/files/server";
import type { StreamRoute } from "@sigo/relay/contract";
import type { AgentProjection } from "@sigo/terminals/server";

import {
  AccessUnavailable,
  SecureChannelInterrupted,
  type MaybeAsync,
} from "./access-authority.ts";
import {
  resolveActiveAgentTerminals,
  resolveFileTargetLocation,
  resolveTerminalLocation,
} from "./files-channel-location.ts";
import { authorizeFilePaneTarget, resolveSpaceLocation } from "./root-target.ts";
import {
  authorizeObserveUpgrade,
  lostChannelReason,
  type StreamChannelRegistration,
} from "./stream-socket.ts";
import type { OpenChannel } from "./terminal-data-channel.ts";
// Files channel registration and lifecycle inside Host daemon (ADR-0038, SIGO-420):
// reuses the generic stream-channel upgrade & Relay tunnel infrastructure from SIGO-419,
// binds Access authorization + immediate revocation watchers (`access.watch`), and serves
// both loopback WebSocket, Relay streaming tunnels, and Desktop hosted MessagePorts.
// Files channel registration and lifecycle inside Host daemon (ADR-0038, SIGO-420):
// reuses the generic stream-channel upgrade & Relay tunnel infrastructure from SIGO-419,
// binds Access authorization + immediate revocation watchers (`access.watch`), and serves
// both loopback WebSocket, Relay streaming tunnels, and Desktop hosted MessagePorts.
// Files channel registration and lifecycle inside Host daemon (ADR-0038, SIGO-420):
// reuses the generic stream-channel upgrade & Relay tunnel infrastructure from SIGO-419,
// binds Access authorization + immediate revocation watchers (`access.watch`), and serves
// both loopback WebSocket, Relay streaming tunnels, and Desktop hosted MessagePorts.
import type { WorkbenchAccess } from "./workbench.ts";

export const FILES_STREAM_ROUTE: StreamRoute = {
  path: FILES_CHANNEL_PATH,
  protocol: FILES_CHANNEL_PROTOCOL,
  contentType: FILES_CHANNEL_CONTENT_TYPE,
  maxMessageBytes: MAX_FILES_FRAME_BYTES,
};

export interface FilesChannelsTestOverrides {
  readonly gitRunner?: ReadOnlyGitRunner | undefined;
  readonly changesDeadlineMs?: number | undefined;
  readonly changesDebounceMs?: number | undefined;
  readonly changesMinIntervalMs?: number | undefined;
  readonly remotePollIntervalMs?: number | undefined;
  readonly searchDeadlineMs?: number | undefined;
  readonly searchNonRepoMaxFiles?: number | undefined;
  readonly searchNonRepoMaxDepth?: number | undefined;
  readonly agentWriteTtlMs?: number | undefined;
}

export interface FilesChannelsOptions {
  readonly coreSessions: CoreSessions;
  readonly agents?: AgentProjection | undefined;
  readonly environmentId: string;
  readonly shuttingDown?: () => boolean;
  readonly overrides?: FilesChannelsTestOverrides | undefined;
}

export class FilesChannels {
  readonly #options: FilesChannelsOptions;
  readonly #reader: FilesReader;
  readonly #watcher: FilesWatcher;
  readonly #replay = new FilesReplayStreams();
  readonly #changesTracker: FilesChangesTracker;
  readonly #remotePoller: RemoteFilesPoller;
  readonly #pathIndex: FilesPathIndex;
  readonly #agentWriteTracker: FilesAgentWriteTracker;
  readonly #sessions = new Set<FilesChannelSession>();

  constructor(options: FilesChannelsOptions) {
    this.#options = options;
    const gitRunner = options.overrides?.gitRunner;
    const resolveMachine = async (machineId: string, signal: AbortSignal) => {
      const session = await options.coreSessions.find(machineId, signal);
      return session?.machine;
    };
    const machineSources = new Map<string, WorktreeSource>();
    const resolveMachineSource = (machineId: string): WorktreeSource => {
      let source = machineSources.get(machineId);
      if (!source) {
        source = createMachineWorktreeSource({ machineId, resolveMachine });
        machineSources.set(machineId, source);
      }
      return source;
    };

    const localSource = createLocalWorktreeSource({ ...(gitRunner && { gitRunner }) });
    this.#reader = createFilesReader({
      source: localSource,
      resolveMachine,
      resolveMachineSource,
      resolveTerminal: (reference, signal) =>
        resolveTerminalLocation(options.coreSessions, options.environmentId, reference, signal),
      resolveFileTarget: (target, signal) =>
        resolveFileTargetLocation(options.coreSessions, options.environmentId, target, signal),
      authorizeFilePanePath: (target, signal) =>
        authorizeFilePaneTarget(
          options.coreSessions,
          options.environmentId,
          target,
          signal,
          async (core, cwd, opSignal) => {
            const source = core.machine ? resolveMachineSource(core.machine.id) : localSource;
            const resolved = await source.resolveRoot(cwd, opSignal);
            return resolved.rootPath;
          },
        ),
      resolveSpace: (target, signal) =>
        resolveSpaceLocation(
          options.coreSessions,
          options.environmentId,
          target,
          signal,
          (coreId) => options.agents?.cwds(coreId),
        ),
    });
    this.#watcher = createLocalFilesWatcher({ ...(gitRunner && { gitRunner }) });
    this.#changesTracker = createFilesChangesTracker({
      watcher: this.#watcher,
      ...(gitRunner && { gitRunner }),
      ...(options.overrides?.changesDeadlineMs !== undefined && {
        deadlineMs: options.overrides.changesDeadlineMs,
      }),
      ...(options.overrides?.changesDebounceMs !== undefined && {
        debounceMs: options.overrides.changesDebounceMs,
      }),
      ...(options.overrides?.changesMinIntervalMs !== undefined && {
        minIntervalMs: options.overrides.changesMinIntervalMs,
      }),
    });
    this.#remotePoller = createRemoteFilesPoller({
      resolveMachine,
      ...(options.overrides?.remotePollIntervalMs !== undefined && {
        pollIntervalMs: options.overrides.remotePollIntervalMs,
      }),
      ...(options.overrides?.changesDeadlineMs !== undefined && {
        deadlineMs: options.overrides.changesDeadlineMs,
      }),
    });
    this.#pathIndex = createFilesPathIndex({
      watcher: this.#watcher,
      ...(gitRunner && { gitRunner }),
      ...(options.overrides?.searchDeadlineMs !== undefined && {
        deadlineMs: options.overrides.searchDeadlineMs,
      }),
      ...(options.overrides?.searchNonRepoMaxFiles !== undefined && {
        nonRepoMaxFiles: options.overrides.searchNonRepoMaxFiles,
      }),
      ...(options.overrides?.searchNonRepoMaxDepth !== undefined && {
        nonRepoMaxDepth: options.overrides.searchNonRepoMaxDepth,
      }),
    });
    this.#agentWriteTracker = createFilesAgentWriteTracker({
      watcher: this.#watcher,
      remotePoller: this.#remotePoller,
      resolveRoot: (handle) => this.#reader.getRoot(handle),
      resolveActiveAgents: (root, signal) =>
        resolveActiveAgentTerminals(options.coreSessions, options.agents, root, signal),
      ...(options.overrides?.agentWriteTtlMs !== undefined && {
        ttlMs: options.overrides.agentWriteTtlMs,
      }),
    });
  }

  get size(): number {
    return this.#sessions.size;
  }

  get reader(): FilesReader {
    return this.#reader;
  }

  get watcher(): FilesWatcher {
    return this.#watcher;
  }

  get changesTracker(): FilesChangesTracker {
    return this.#changesTracker;
  }

  get remotePoller(): RemoteFilesPoller {
    return this.#remotePoller;
  }

  get pathIndex(): FilesPathIndex {
    return this.#pathIndex;
  }

  get agentWriteTracker(): FilesAgentWriteTracker {
    return this.#agentWriteTracker;
  }

  authorize(
    access: WorkbenchAccess,
    proof: unknown,
  ): MaybeAsync<"session_required" | "invalid_request" | "invalid_proof" | undefined> {
    return authorizeObserveUpgrade(access, proof);
  }

  open(access: WorkbenchAccess, transport: FilesChannelTransport): OpenChannel {
    const lifetime = new AbortController();
    let cleanup: (() => void) | undefined;
    const session = createFilesChannelSession({
      reader: this.#reader,
      replay: {
        streams: this.#replay,
        scope: access.outputReplayScope ?? access.controlScopeId,
        retainOnInterruption: () =>
          access.outputReplayScope !== undefined &&
          (lifetime.signal.reason instanceof AccessUnavailable ||
            lifetime.signal.reason instanceof SecureChannelInterrupted),
      },
      watcher: this.#watcher,
      changesTracker: this.#changesTracker,
      remotePoller: this.#remotePoller,
      pathIndex: this.#pathIndex,
      agentWriteTracker: this.#agentWriteTracker,
      transport,
      onClose: () => {
        cleanup?.();
        cleanup = undefined;
        this.#sessions.delete(session);
        if (!lifetime.signal.aborted) lifetime.abort();
      },
    });
    this.#sessions.add(session);
    session.start();

    cleanup = access.watch(lifetime);
    const onLost = () => {
      session.end(lostChannelReason(access, lifetime.signal, this.#options.shuttingDown));
    };
    if (lifetime.signal.aborted) onLost();
    else lifetime.signal.addEventListener("abort", onLost, { once: true });

    return {
      receive: (bytes) => session.receive(bytes),
      close: () => session.close(),
    };
  }

  closeAll(reason: FilesChannelEndReason): void {
    for (const session of this.#sessions) {
      session.end(reason);
    }
    this.#agentWriteTracker.dispose();
    this.#replay.closeAll();
    this.#remotePoller.closeAll();
    this.#changesTracker.closeAll();
    this.#pathIndex.dispose();
    void this.#watcher.closeAll();
  }
}

export function filesChannelRegistration(channels: FilesChannels): StreamChannelRegistration {
  return {
    route: FILES_STREAM_ROUTE,
    protocolMismatchError: "files_protocol_mismatch",
    authorize: (access, proof) => channels.authorize(access, proof),
    open: (access, ws) => {
      const channel = channels.open(access, {
        send: (bytes) => ws.send(bytes),
        drained: () => ws.drained(),
        close: (reason) => ws.close(reason === "protocol_error" ? 1002 : 1000, reason),
      });
      return {
        message: (data) => channel.receive(data),
        close: () => channel.close(),
      };
    },
  };
}
