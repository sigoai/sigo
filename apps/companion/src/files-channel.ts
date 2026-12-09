import { realpath } from "node:fs/promises";
import { basename, dirname, posix, relative, sep } from "node:path";

import { DeviceTrustRevoked } from "@sigo/access/server";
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
  type ActiveAgentTerminal,
  type FilePanePathAuthorization,
  type FilesAgentWriteTracker,
  type FilesChangesTracker,
  type FilesChannelSession,
  type FilesChannelTransport,
  type FilesPathIndex,
  type FilesReader,
  type FilesRootOpenFileTarget,
  type FilesWatcher,
  type FileTargetLocation,
  type ManagedFilesRoot,
  type RemoteFilesPoller,
  type TerminalLocation,
  type WorktreeSource,
} from "@sigo/files/server";
import { nodeFiles } from "@sigo/layout/contract";
import { readLayout } from "@sigo/layout/server";
import type { StreamTunnelRoute } from "@sigo/relay/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import type { AgentProjection } from "@sigo/terminals/server";
import { z } from "zod";

import { authorizeObserveUpgrade, type StreamChannelRegistration } from "./stream-socket.ts";
import type { OpenChannel } from "./terminal-data-channel.ts";
import type { WorkbenchAccess } from "./workbench.ts";

// Files channel registration and lifecycle inside Companion (ADR-0038, SIGO-420):
// reuses the generic stream-channel upgrade & Relay tunnel infrastructure from SIGO-419,
// binds Access authorization + immediate revocation watchers (`access.watch`), and serves
// both loopback WebSocket, Relay streaming tunnels, and Desktop hosted MessagePorts.

const coreCwdSchema = z.string().min(1).max(4096).nullish();
const terminalFactsSchema = z.object({
  address: z.string().optional(),
  name: z.string().nullish(),
  title: z.string().optional(),
  state: z.enum(["live", "finished"]).optional(),
  reported: z.boolean().optional(),
  cwd: coreCwdSchema,
  foreground: z.object({ cwd: coreCwdSchema }).nullish(),
  status: z
    .object({
      state: z.string().optional(),
      app: z.string().optional(),
      title: z.string().optional(),
    })
    .nullish(),
});
const directoryShapeSchema = z.object({
  terminals: z.array(terminalFactsSchema).optional(),
});

export const FILES_STREAM_ROUTE: StreamTunnelRoute = {
  path: FILES_CHANNEL_PATH,
  protocol: FILES_CHANNEL_PROTOCOL,
  contentType: FILES_CHANNEL_CONTENT_TYPE,
  maxMessageBytes: MAX_FILES_FRAME_BYTES,
  downstreamFraming: "message",
  unavailableError: "files_unavailable",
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

async function resolveTerminalLocation(
  coreSessions: CoreSessions,
  environmentId: string,
  reference: TerminalReference,
  signal: AbortSignal,
): Promise<TerminalLocation | undefined> {
  if (reference.environmentId !== environmentId) return undefined;
  const core = await coreSessions.find(reference.coreId, signal);
  if (!core) return undefined;
  const machine = core.machine;
  const isRemoteMachine = Boolean(machine);
  const machineMeta = machine ? { machineId: machine.id, machineName: machine.name } : {};

  const liveFacts = terminalFactsSchema.safeParse(
    await core.terminal(reference.address, signal).catch(() => undefined),
  );
  const liveCwd = liveFacts.data?.foreground?.cwd ?? liveFacts.data?.cwd;
  if (liveCwd) {
    return { cwd: liveCwd, isRemoteMachine, ...machineMeta };
  }

  // Fallback for minimal protocol fixtures whose directory carries terminal cwd without terminal.get.
  const directory = directoryShapeSchema.safeParse(core.directory);
  const listed = directory.data?.terminals?.find((item) => item.address === reference.address);
  const listedCwd = listed?.foreground?.cwd ?? listed?.cwd;
  if (listedCwd) {
    return { cwd: listedCwd, isRemoteMachine, ...machineMeta };
  }
  return undefined;
}

async function canonicalLocalPath(filePath: string): Promise<string | undefined> {
  try {
    return await realpath(filePath);
  } catch {
    try {
      const parent = await realpath(dirname(filePath));
      const name = basename(filePath);
      return name ? `${parent}${sep}${name}` : undefined;
    } catch {
      return undefined;
    }
  }
}

function isInsideRootPath(rootPath: string, filePath: string, remote: boolean): boolean {
  if (remote) {
    const normRoot = rootPath.replace(/\\/g, "/").replace(/\/+$/, "");
    const normFile = filePath.replace(/\\/g, "/");
    const rel = posix.relative(normRoot, normFile);
    return Boolean(rel && rel !== "." && !rel.startsWith(".."));
  }
  const rel = relative(rootPath, filePath);
  return Boolean(rel && rel !== "." && !rel.startsWith("..") && !rel.includes("\0"));
}

async function authorizeFilePaneTarget(
  coreSessions: CoreSessions,
  environmentId: string,
  localSource: WorktreeSource,
  resolveMachineSource: (machineId: string) => WorktreeSource,
  target: FilesRootOpenFileTarget,
  signal: AbortSignal,
): Promise<FilePanePathAuthorization | undefined> {
  if (target.environmentId !== environmentId) return undefined;
  const core = await coreSessions.find(target.coreId, signal);
  if (!core || signal.aborted) return undefined;
  const isRemote = Boolean(core.machine);
  const canonicalTarget = isRemote ? target.path : await canonicalLocalPath(target.path);

  // 1. Check active `LayoutDocument` (`herdr-app`) `{ file: { path } }` blocks on this core.
  const layout = await readLayout(core.documents(signal)).catch(() => undefined);
  if (layout?.value) {
    for (const space of layout.value.spaces) {
      for (const tab of space.tabs) {
        for (const pinnedPath of nodeFiles(tab.root)) {
          if (pinnedPath === target.path) return "layout";
          if (!isRemote && canonicalTarget) {
            const canonicalPinned = await canonicalLocalPath(pinnedPath);
            if (canonicalPinned && canonicalPinned === canonicalTarget) return "layout";
          }
        }
      }
    }
  }

  // 2. Check whether the path lies inside any live terminal's Files root on this core.
  const directory = directoryShapeSchema.safeParse(core.directory);
  const terminals = directory.data?.terminals ?? [];
  const seenCwds = new Set<string>();
  const source = core.machine ? resolveMachineSource(core.machine.id) : localSource;
  const targetToCheck = canonicalTarget ?? target.path;
  for (const terminal of terminals) {
    if (signal.aborted) return undefined;
    if (terminal.state === "finished") continue;
    const cwd = terminal.foreground?.cwd ?? terminal.cwd;
    if (!cwd || seenCwds.has(cwd)) continue;
    seenCwds.add(cwd);
    try {
      const resolved = await source.resolveRoot(cwd, signal);
      if (isInsideRootPath(resolved.rootPath, targetToCheck, isRemote)) {
        return "terminal_root";
      }
    } catch {
      // Ignore terminals whose cwd cannot be resolved into a Files root.
    }
  }

  return undefined;
}

async function resolveFileTargetLocation(
  coreSessions: CoreSessions,
  environmentId: string,
  target: { readonly environmentId: string; readonly coreId: string },
  signal: AbortSignal,
): Promise<FileTargetLocation | undefined> {
  if (target.environmentId !== environmentId) return undefined;
  const core = await coreSessions.find(target.coreId, signal);
  if (!core) return undefined;
  const machine = core.machine;
  return machine
    ? { isRemoteMachine: true, machineId: machine.id, machineName: machine.name }
    : { isRemoteMachine: false };
}

async function resolveActiveAgentTerminals(
  coreSessions: CoreSessions,
  agents: AgentProjection | undefined,
  root: ManagedFilesRoot,
  signal: AbortSignal,
): Promise<readonly ActiveAgentTerminal[]> {
  let sessions;
  try {
    sessions = await coreSessions.list(signal);
  } catch {
    return [];
  }
  if (signal.aborted) return [];

  const targetMachineId = root.resolved.isRemoteMachine ? root.resolved.machineId : undefined;
  const matchingSessions = sessions.filter((session) =>
    root.resolved.isRemoteMachine
      ? targetMachineId !== undefined &&
        (session.machine?.id === targetMachineId || session.coreId === targetMachineId)
      : !session.machine,
  );
  if (matchingSessions.length === 0) return [];

  const matchingCoreIds = new Set(matchingSessions.map((session) => session.coreId));
  const seenByKey = new Set<string>();
  const active: ActiveAgentTerminal[] = [];

  const projected = agents?.current();
  if (projected) {
    for (const entry of projected.inbox.entries) {
      if (!matchingCoreIds.has(entry.reference.coreId)) continue;
      const key = `${entry.reference.coreId}:${entry.reference.address}`;
      seenByKey.add(key);
      if (entry.state !== "working") continue;
      const cwd = entry.cwd ?? agents?.cwds(entry.reference.coreId).get(entry.reference.address);
      if (!cwd) continue;
      const name = entry.agent?.trim() || entry.title.trim() || null;
      active.push({
        id: key,
        cwd,
        name,
        ...(targetMachineId !== undefined ? { machineId: targetMachineId } : {}),
      });
    }
  }

  // Fallback for Bot-owned terminals (omitted from Inbox) and test environments without AgentProjection.
  for (const session of matchingSessions) {
    const directory = directoryShapeSchema.safeParse(session.directory);
    const terminals = directory.data?.terminals;
    if (!terminals) continue;
    for (const terminal of terminals) {
      if (!terminal.address) continue;
      const key = `${session.coreId}:${terminal.address}`;
      if (seenByKey.has(key)) continue;
      if (terminal.state === "finished") continue;
      if (terminal.status?.state !== "working") continue;
      const cwd = terminal.foreground?.cwd ?? terminal.cwd;
      if (!cwd) continue;
      const name =
        terminal.status.app?.trim() ||
        terminal.name?.trim() ||
        terminal.status.title?.trim() ||
        terminal.title?.trim() ||
        null;
      active.push({
        id: key,
        cwd,
        name,
        ...(targetMachineId !== undefined ? { machineId: targetMachineId } : {}),
      });
    }
  }

  return active;
}

export class FilesChannels {
  readonly #options: FilesChannelsOptions;
  readonly #reader: FilesReader;
  readonly #watcher: FilesWatcher;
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
          localSource,
          resolveMachineSource,
          target,
          signal,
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
  ): "session_required" | "invalid_request" | "invalid_proof" | undefined {
    return authorizeObserveUpgrade(access, proof);
  }

  open(access: WorkbenchAccess, transport: FilesChannelTransport): OpenChannel {
    const lifetime = new AbortController();
    let cleanup: (() => void) | undefined;
    const session = createFilesChannelSession({
      reader: this.#reader,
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
      const reason: FilesChannelEndReason = this.#options.shuttingDown?.()
        ? "shutdown"
        : lifetime.signal.reason instanceof DeviceTrustRevoked
          ? "access_revoked"
          : !access.active()
            ? "session_ended"
            : "core_changed";
      session.end(reason);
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
