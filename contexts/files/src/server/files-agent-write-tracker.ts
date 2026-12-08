import { realpathSync } from "node:fs";
import { resolve } from "node:path";

import {
  FILES_AGENT_WRITE_TTL_MS,
  FILES_WATCH_MAX_AGENT_WRITES,
  type FilesAgentWrite,
} from "../contract.ts";
import type { ManagedFilesRoot } from "./files-reader.ts";
import type { FilesWatcher, FilesWatchNotification } from "./local-worktree-watcher.ts";
import type { RemoteFilesPoller } from "./remote-worktree-poller.ts";
import { canonicalWorktreeRootKey, type ResolvedWorktreeRoot } from "./worktree-source.ts";

// Server-side agent write attribution tracker (ADR-0038, SIGO-430):
// - Correlates local (`FilesWatcher.onEvent`) and remote (`RemoteFilesPoller.onEvent`) file
//   mutations with live `In progress` (`working`) agent terminals whose cwd lies inside that root.
// - Never reads agent transcripts; uses authoritative core terminal status only.
// - Holds each file mark for 4 s after its last write, refreshes on subsequent writes, names the
//   agent ONLY when exactly one qualifying agent terminal is in progress for that root, and clears
//   on expiry or file deletion.
// - Broadcasts authoritative active write snapshots to every client watching that root.

const MAX_AGENT_NAME_LENGTH = 128;

export interface ActiveAgentTerminal {
  /** Unique terminal identifier (e.g. `${coreId}:${address}`). */
  readonly id: string;
  /** Live terminal working directory (`foreground.cwd ?? cwd`). */
  readonly cwd: string;
  /** Agent display name when known (`status.app || terminal.name || terminal.title || null`). */
  readonly name: string | null;
  /** Permanent remote `hc machine` core id when the terminal lives on a remote machine. */
  readonly machineId?: string | undefined;
}

export type ResolveActiveAgentTerminals = (
  root: ManagedFilesRoot,
  signal: AbortSignal,
) => Promise<readonly ActiveAgentTerminal[]> | readonly ActiveAgentTerminal[];

export type FilesAgentWriteListener = (writes: readonly FilesAgentWrite[]) => void;

export interface FilesAgentWriteSubscription {
  unsubscribe(): void;
}

export interface FilesAgentWriteTrackerOptions {
  readonly watcher?: FilesWatcher | undefined;
  readonly remotePoller?: RemoteFilesPoller | undefined;
  readonly resolveRoot?: ((rootHandle: string) => ManagedFilesRoot | undefined) | undefined;
  readonly resolveActiveAgents: ResolveActiveAgentTerminals;
  /** Optional local path normalizer (defaults to `realpathSync` with `path.resolve` fallback). */
  readonly normalizeLocalPath?: ((path: string) => string) | undefined;
  /** Duration a file mark remains active after its last change (defaults to 4,000 ms). */
  readonly ttlMs?: number | undefined;
  /** Clock override for deterministic tests (defaults to `Date.now`). */
  readonly now?: (() => number) | undefined;
}

export interface FilesAgentWriteTracker {
  /** Observe authoritative active agent-write snapshots for a watched root. */
  observe(
    root: ManagedFilesRoot,
    listener: FilesAgentWriteListener,
    signal: AbortSignal,
  ): FilesAgentWriteSubscription;
  /** Synchronously read currently active (non-expired) agent writes for a root. */
  getActiveWrites(root: ManagedFilesRoot): readonly FilesAgentWrite[];
  /** Clear all pending expiry timers and detach passive watcher/poller hooks. */
  dispose(): void;
}

interface ActiveWriteEntry {
  readonly path: string;
  readonly agentName: string | null;
  readonly updatedAt: number;
  readonly expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

interface TrackedRootState {
  readonly key: string;
  root: ManagedFilesRoot;
  readonly listeners: Set<FilesAgentWriteListener>;
  readonly active: Map<string, ActiveWriteEntry>;
  processChain: Promise<void>;
}

function defaultNormalizeLocalPath(inputPath: string): string {
  try {
    return realpathSync(inputPath);
  } catch {
    return resolve(inputPath);
  }
}

function normalizePosixPrefix(pathValue: string): string {
  const collapsed = pathValue.replaceAll("\\", "/").replace(/\/+/g, "/");
  if (collapsed === "/") return "/";
  return collapsed.endsWith("/") ? collapsed.slice(0, -1) : collapsed;
}

function normalizeWindowsPrefix(pathValue: string): string {
  const slashes = pathValue.replaceAll("\\", "/").replace(/\/+/g, "/");
  const trimmed = slashes.length > 3 && slashes.endsWith("/") ? slashes.slice(0, -1) : slashes;
  return trimmed.toLowerCase();
}

/** Check whether a terminal's working directory lies inside (or equals) a resolved Files root. */
export function isTerminalCwdInsideRoot(
  cwd: string,
  root: ResolvedWorktreeRoot,
  normalizeLocalPath: (path: string) => string = defaultNormalizeLocalPath,
): boolean {
  if (!cwd) return false;
  if (root.isRemoteMachine) {
    if (root.platform === "windows") {
      const normRoot = normalizeWindowsPrefix(root.rootPath);
      const normCwd = normalizeWindowsPrefix(cwd);
      if (normRoot.endsWith("/")) {
        return normCwd === normRoot || normCwd.startsWith(normRoot);
      }
      return normCwd === normRoot || normCwd.startsWith(`${normRoot}/`);
    }
    const normRoot = normalizePosixPrefix(root.rootPath);
    const normCwd = normalizePosixPrefix(cwd);
    if (normRoot === "/") return normCwd.startsWith("/");
    return normCwd === normRoot || normCwd.startsWith(`${normRoot}/`);
  }

  const normRoot = normalizePosixPrefix(normalizeLocalPath(root.rootPath));
  const normCwd = normalizePosixPrefix(normalizeLocalPath(cwd));
  if (normRoot === "/") return normCwd.startsWith("/");
  return normCwd === normRoot || normCwd.startsWith(`${normRoot}/`);
}

function sanitizeAgentName(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  return trimmed.length > MAX_AGENT_NAME_LENGTH ? trimmed.slice(0, MAX_AGENT_NAME_LENGTH) : trimmed;
}

function snapshotActiveWrites(active: ReadonlyMap<string, ActiveWriteEntry>): FilesAgentWrite[] {
  return [...active.values()]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map(({ path, agentName, updatedAt, expiresAt }) => ({
      path,
      agentName,
      updatedAt,
      expiresAt,
    }));
}

export function createFilesAgentWriteTracker(
  options: FilesAgentWriteTrackerOptions,
): FilesAgentWriteTracker {
  const ttlMs = Math.max(1, options.ttlMs ?? FILES_AGENT_WRITE_TTL_MS);
  const now = options.now ?? (() => Date.now());
  const normalizeLocalPath = options.normalizeLocalPath ?? defaultNormalizeLocalPath;

  const roots = new Map<string, TrackedRootState>();
  const disposal = new AbortController();
  let disposed = false;

  function findOrCreateState(root: ManagedFilesRoot): TrackedRootState {
    const key = canonicalWorktreeRootKey(root.resolved);
    let state = roots.get(key);
    if (!state) {
      state = {
        key,
        root,
        listeners: new Set(),
        active: new Map(),
        processChain: Promise.resolve(),
      };
      roots.set(key, state);
    } else {
      state.root = root;
    }
    return state;
  }

  function resolveRootForNotification(
    notification: FilesWatchNotification,
  ): ManagedFilesRoot | undefined {
    const direct = options.resolveRoot?.(notification.rootHandle);
    if (direct) return direct;
    for (const state of roots.values()) {
      if (
        state.root.info.handle === notification.rootHandle ||
        (!state.root.resolved.isRemoteMachine &&
          state.root.resolved.rootPath === notification.rootPath)
      ) {
        return state.root;
      }
    }
    return undefined;
  }

  function pruneIfIdle(state: TrackedRootState): void {
    if (state.listeners.size === 0 && state.active.size === 0) {
      if (roots.get(state.key) === state) {
        roots.delete(state.key);
      }
    }
  }

  function emitSnapshot(state: TrackedRootState): void {
    if (disposed) return;
    const writes = snapshotActiveWrites(state.active);
    for (const listener of Array.from(state.listeners)) {
      if (!state.listeners.has(listener)) continue;
      try {
        listener(writes);
      } catch {
        // Isolate listener failures so sibling subscribers still receive updates.
      }
    }
    pruneIfIdle(state);
  }

  function clearAllMarksForState(state: TrackedRootState, notify: boolean): void {
    const hadAny = state.active.size > 0;
    for (const entry of state.active.values()) {
      clearTimeout(entry.timer);
    }
    state.active.clear();
    if (notify && hadAny) {
      emitSnapshot(state);
    } else {
      pruneIfIdle(state);
    }
  }

  function enforceMaxEntries(state: TrackedRootState): void {
    while (state.active.size > FILES_WATCH_MAX_AGENT_WRITES) {
      let oldestPath: string | undefined;
      let oldestUpdated = Number.POSITIVE_INFINITY;
      for (const [path, entry] of state.active) {
        if (entry.updatedAt < oldestUpdated) {
          oldestUpdated = entry.updatedAt;
          oldestPath = path;
        }
      }
      if (!oldestPath) break;
      const evicted = state.active.get(oldestPath);
      if (evicted) clearTimeout(evicted.timer);
      state.active.delete(oldestPath);
    }
  }

  async function processNotification(
    state: TrackedRootState,
    notification: FilesWatchNotification,
  ): Promise<void> {
    if (disposed || notification.files.length === 0) return;

    const writtenPaths: string[] = [];
    let removedExisting = false;

    for (const change of notification.files) {
      if (change.kind === "delete") {
        const existing = state.active.get(change.path);
        if (existing) {
          clearTimeout(existing.timer);
          state.active.delete(change.path);
          removedExisting = true;
        }
      } else {
        writtenPaths.push(change.path);
      }
    }

    if (writtenPaths.length === 0) {
      if (removedExisting) {
        emitSnapshot(state);
      }
      return;
    }

    let candidates: readonly ActiveAgentTerminal[];
    try {
      candidates = await options.resolveActiveAgents(state.root, disposal.signal);
    } catch {
      if (removedExisting) emitSnapshot(state);
      return;
    }

    if (disposed || disposal.signal.aborted) return;

    const qualifyingById = new Map<string, ActiveAgentTerminal>();
    for (const terminal of candidates) {
      if (state.root.resolved.isRemoteMachine) {
        if (
          terminal.machineId !== undefined &&
          terminal.machineId !== state.root.resolved.machineId
        ) {
          continue;
        }
      } else if (terminal.machineId !== undefined) {
        continue;
      }
      if (!isTerminalCwdInsideRoot(terminal.cwd, state.root.resolved, normalizeLocalPath)) {
        continue;
      }
      qualifyingById.set(terminal.id, terminal);
    }

    if (qualifyingById.size === 0) {
      if (removedExisting) {
        emitSnapshot(state);
      }
      return;
    }

    const qualifying = [...qualifyingById.values()];
    const agentName = qualifying.length === 1 ? sanitizeAgentName(qualifying[0]?.name) : null;
    const updatedAt = Math.max(0, Math.floor(now()));
    const expiresAt = updatedAt + ttlMs;

    for (const filePath of writtenPaths) {
      const existing = state.active.get(filePath);
      if (existing) {
        clearTimeout(existing.timer);
      }
      const timer = setTimeout(() => {
        const current = state.active.get(filePath);
        if (current && current.timer === timer) {
          state.active.delete(filePath);
          emitSnapshot(state);
        }
      }, ttlMs);
      state.active.set(filePath, {
        path: filePath,
        agentName,
        updatedAt,
        expiresAt,
        timer,
      });
    }

    enforceMaxEntries(state);
    emitSnapshot(state);
  }

  function handleWatchNotification(notification: FilesWatchNotification): void {
    if (disposed || notification.files.length === 0) return;
    const managed = resolveRootForNotification(notification);
    if (!managed) return;
    const state = findOrCreateState(managed);
    // Serialize per root so concurrent async terminal lookups preserve causal order.
    state.processChain = state.processChain
      .then(() => processNotification(state, notification))
      .catch(() => {
        // Isolate unexpected errors from future notifications.
      });
  }

  const unsubscribes: (() => void)[] = [];
  if (options.watcher) {
    unsubscribes.push(options.watcher.onEvent(handleWatchNotification));
    if (options.watcher.onRootReleased) {
      unsubscribes.push(
        options.watcher.onRootReleased((releasedRootPath) => {
          for (const state of Array.from(roots.values())) {
            if (
              !state.root.resolved.isRemoteMachine &&
              state.root.resolved.rootPath === releasedRootPath
            ) {
              clearAllMarksForState(state, false);
            }
          }
        }),
      );
    }
  }
  if (options.remotePoller) {
    unsubscribes.push(options.remotePoller.onEvent(handleWatchNotification));
  }

  return {
    observe(root, listener, signal): FilesAgentWriteSubscription {
      if (disposed || signal.aborted) {
        return { unsubscribe() {} };
      }
      const state = findOrCreateState(root);
      state.listeners.add(listener);

      let active = true;
      const cleanup = (): void => {
        if (!active) return;
        active = false;
        signal.removeEventListener("abort", cleanup);
        state.listeners.delete(listener);
        pruneIfIdle(state);
      };
      signal.addEventListener("abort", cleanup, { once: true });
      return { unsubscribe: cleanup };
    },

    getActiveWrites(root): readonly FilesAgentWrite[] {
      const state = roots.get(canonicalWorktreeRootKey(root.resolved));
      if (!state || state.active.size === 0) return [];
      return snapshotActiveWrites(state.active);
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      disposal.abort();
      for (const unsub of unsubscribes) {
        unsub();
      }
      unsubscribes.length = 0;
      for (const state of Array.from(roots.values())) {
        clearAllMarksForState(state, false);
        state.listeners.clear();
      }
      roots.clear();
    },
  };
}
