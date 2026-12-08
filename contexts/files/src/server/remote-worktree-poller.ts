import { createHash } from "node:crypto";

import { CoreRpcError, type CoreMachineTarget } from "@sigo/environment/server";

import {
  FILES_CHANGES_DEADLINE_MS,
  FILES_CHANGES_MAX_ENTRIES,
  FILES_REMOTE_POLL_INTERVAL_MS,
  FILES_TEXT_MAX_LINES,
  FILES_WATCH_MAX_DIRS_PER_EVENT,
  FILES_WATCH_MAX_FILES_PER_EVENT,
  parentRelativeDir,
  validateRelativePath,
  type FilesChangeEntry,
  type FilesChangesSnapshot,
  type FilesWatchEventKind,
  type FilesWatchFileChange,
} from "../contract.ts";
import type { FilesChangesListener, FilesChangesSubscription } from "./files-changes-tracker.ts";
import type { ManagedFilesRoot } from "./files-reader.ts";
import { computeWorkingTreeChanges } from "./git-changes.ts";
import type {
  FilesRootWatchSubscription,
  FilesWatchListener,
  FilesWatchNotification,
} from "./local-worktree-watcher.ts";
import {
  createMachineGitRunner,
  isMachineUnavailableError,
  type MachineTargetResolver,
} from "./machine-worktree-source.ts";
import { canonicalWorktreeRootKey } from "./worktree-source.ts";

// Single-flight 2 s poller for remote `hc machine` roots (ADR-0038, SIGO-427):
// - No `@parcel/watcher`; polls working-tree changes, branch, and open watched files every 2 s.
// - Runs ONLY while >= 1 client watches the root AND >= 1 watching client reports `visible: true`.
// - Stops immediately (clears timer + aborts in-flight RPCs) when all clients leave or become hidden.
// - Remote machine disconnects degrade only that machine's roots (never affecting local or other remote roots).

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

interface WatchSubRecord {
  readonly clientId: RemotePollerClientId;
  readonly listener: FilesWatchListener;
}

interface ChangesSubRecord {
  readonly clientId: RemotePollerClientId;
  readonly listener: FilesChangesListener;
}

interface ActiveRemoteRoot {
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

function joinRemotePath(rootPath: string, relativePath: string): string {
  const trimmed = rootPath.replace(/[\\/]+$/, "");
  return trimmed.length === 0 ? `/${relativePath}` : `${trimmed}/${relativePath}`;
}

function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function changeEntriesEqual(left: FilesChangeEntry, right: FilesChangeEntry): boolean {
  return (
    left.path === right.path &&
    left.status === right.status &&
    Boolean(left.untracked) === Boolean(right.untracked) &&
    Boolean(left.binary) === Boolean(right.binary) &&
    left.added === right.added &&
    left.removed === right.removed
  );
}

function snapshotsEqual(
  left: FilesChangesSnapshot | undefined,
  right: FilesChangesSnapshot,
): boolean {
  if (!left) return false;
  if (
    left.root !== right.root ||
    left.isGitRepo !== right.isGitRepo ||
    left.unavailable !== right.unavailable ||
    left.unavailableReason !== right.unavailableReason ||
    Boolean(left.truncated) !== Boolean(right.truncated) ||
    left.summary.fileCount !== right.summary.fileCount ||
    left.summary.added !== right.summary.added ||
    left.summary.removed !== right.summary.removed ||
    left.entries.length !== right.entries.length
  ) {
    return false;
  }
  for (let i = 0; i < left.entries.length; i += 1) {
    const a = left.entries[i];
    const b = right.entries[i];
    if (!a || !b || !changeEntriesEqual(a, b)) return false;
  }
  return true;
}

function buildUnavailableSnapshot(
  rootHandle: string,
  previous: FilesChangesSnapshot | undefined,
  reason: "timeout" | "failed",
): FilesChangesSnapshot {
  if (previous) {
    return {
      root: rootHandle,
      isGitRepo: previous.isGitRepo,
      entries: previous.entries,
      summary: previous.summary,
      ...(previous.truncated ? { truncated: true } : {}),
      unavailable: true,
      unavailableReason: reason,
    };
  }
  return {
    root: rootHandle,
    isGitRepo: true,
    entries: [],
    summary: { fileCount: 0, added: 0, removed: 0 },
    unavailable: true,
    unavailableReason: reason,
  };
}

async function fingerprintRemoteFile(
  machine: CoreMachineTarget,
  root: ManagedFilesRoot,
  relPath: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  const absPath = joinRemotePath(root.resolved.rootPath, relPath);
  if (!machine.readFile) return undefined;
  try {
    const textResult = await machine.readFile(
      { path: absPath, offset: 1, limit: FILES_TEXT_MAX_LINES },
      signal,
    );
    return `text:${textResult.lines}:${sha256Hex(textResult.text)}`;
  } catch (error) {
    if (signal.aborted || isMachineUnavailableError(error)) {
      return undefined;
    }
    if (error instanceof CoreRpcError) {
      if (error.kind === "not_found") return "missing";
      if (error.kind === "not_text") {
        if (root.resolved.platform === "windows") {
          return "binary:windows";
        }
        try {
          const catRes = await machine.exec(
            { argv: ["cat", absPath], cwd: root.resolved.rootPath, timeoutSeconds: 5 },
            signal,
          );
          if (signal.aborted || catRes.timedOut) return undefined;
          if (catRes.code !== 0) {
            return /no such file|not found|enoent/i.test(catRes.stderr.toString("utf8"))
              ? "missing"
              : undefined;
          }
          return `bin:${catRes.truncated ? "trunc" : catRes.stdout.byteLength}:${sha256Hex(catRes.stdout)}`;
        } catch {
          return undefined;
        }
      }
    }
    return undefined;
  }
}

export function createRemoteFilesPoller(options: RemoteFilesPollerOptions): RemoteFilesPoller {
  const pollIntervalMs = options.pollIntervalMs ?? FILES_REMOTE_POLL_INTERVAL_MS;
  const deadlineMs = options.deadlineMs ?? FILES_CHANGES_DEADLINE_MS;
  const maxEntries = options.maxEntries ?? FILES_CHANGES_MAX_ENTRIES;

  const roots = new Map<string, ActiveRemoteRoot>();
  const clientVisibility = new Map<RemotePollerClientId, boolean>();
  const clientOpenFiles = new Map<RemotePollerClientId, Map<string, readonly string[]>>();
  const passiveListeners = new Set<FilesWatchListener>();

  function isClientVisible(clientId: RemotePollerClientId): boolean {
    return clientVisibility.get(clientId) ?? true;
  }

  function hasVisibleSubscriber(entry: ActiveRemoteRoot): boolean {
    for (const sub of entry.watchSubs) {
      if (isClientVisible(sub.clientId)) return true;
    }
    for (const sub of entry.changesSubs) {
      if (isClientVisible(sub.clientId)) return true;
    }
    return false;
  }

  function collectVisibleOpenFiles(entry: ActiveRemoteRoot): readonly string[] {
    const unique = new Set<string>();
    const watchingClients = new Set<RemotePollerClientId>();
    for (const sub of entry.watchSubs) watchingClients.add(sub.clientId);
    for (const sub of entry.changesSubs) watchingClients.add(sub.clientId);

    for (const clientId of watchingClients) {
      if (!isClientVisible(clientId)) continue;
      const byRoot = clientOpenFiles.get(clientId);
      const paths = byRoot?.get(entry.root.info.handle);
      if (!paths) continue;
      for (const relPath of paths) {
        unique.add(relPath);
      }
    }
    return [...unique];
  }

  function emitChanges(entry: ActiveRemoteRoot, snapshot: FilesChangesSnapshot): void {
    if (entry.disposed) return;
    entry.lastSnapshot = snapshot;
    for (const sub of Array.from(entry.changesSubs)) {
      if (entry.disposed || !entry.changesSubs.has(sub)) continue;
      try {
        sub.listener(snapshot);
      } catch {
        // Isolate misbehaving client listener from sibling subscribers.
      }
    }
  }

  function emitWatch(entry: ActiveRemoteRoot, notification: FilesWatchNotification): void {
    if (entry.disposed) return;
    for (const sub of Array.from(entry.watchSubs)) {
      if (entry.disposed || !entry.watchSubs.has(sub)) continue;
      try {
        sub.listener(notification);
      } catch {
        // Isolate misbehaving client listener from sibling subscribers.
      }
    }
    for (const listener of Array.from(passiveListeners)) {
      try {
        listener(notification);
      } catch {
        // Isolate passive server hook failures.
      }
    }
  }

  function stopPolling(entry: ActiveRemoteRoot): void {
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    if (entry.inFlight) {
      entry.inFlight.abort();
      entry.inFlight = undefined;
    }
  }

  function releaseEntry(entry: ActiveRemoteRoot): void {
    if (entry.disposed) return;
    entry.disposed = true;
    stopPolling(entry);
    entry.watchSubs.clear();
    entry.changesSubs.clear();
    entry.openFileFingerprints.clear();
    if (roots.get(entry.key) === entry) {
      roots.delete(entry.key);
    }
  }

  function scheduleNextTick(entry: ActiveRemoteRoot): void {
    if (entry.disposed || entry.inFlight || entry.timer !== undefined) return;
    if (!hasVisibleSubscriber(entry)) return;
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      void runPollCycle(entry);
    }, pollIntervalMs);
  }

  function reconcilePollingState(entry: ActiveRemoteRoot): void {
    if (entry.disposed) return;
    if (entry.watchSubs.size === 0 && entry.changesSubs.size === 0) {
      releaseEntry(entry);
      return;
    }
    if (!hasVisibleSubscriber(entry)) {
      stopPolling(entry);
      return;
    }
    if (!entry.inFlight && entry.timer === undefined) {
      void runPollCycle(entry);
    }
  }

  async function runPollCycle(entry: ActiveRemoteRoot): Promise<void> {
    if (entry.disposed || entry.inFlight || !hasVisibleSubscriber(entry)) return;
    const controller = new AbortController();
    entry.inFlight = controller;
    const signal = controller.signal;
    const rootHandle = entry.root.info.handle;
    const machineId = entry.root.resolved.machineId;

    try {
      let machine: CoreMachineTarget | undefined;
      if (machineId) {
        try {
          machine = await options.resolveMachine(machineId, signal);
        } catch {
          machine = undefined;
        }
      }

      if (entry.disposed || signal.aborted) return;

      if (!machine || machine.state !== "connected") {
        const degraded = buildUnavailableSnapshot(rootHandle, entry.lastSnapshot, "failed");
        if (!snapshotsEqual(entry.lastSnapshot, degraded)) {
          emitChanges(entry, degraded);
        }
        return;
      }

      const fileChanges = new Map<string, FilesWatchEventKind>();
      let gitMetaChanged = false;
      let changesChanged = false;
      let branchUpdate: string | null | undefined;

      if (entry.root.resolved.kind === "git" && entry.root.scopedFilePath === undefined) {
        const gitRunner = createMachineGitRunner(machine, {
          timeoutSeconds: Math.max(1, Math.ceil(deadlineMs / 1000)),
        });

        const [changesResult, branchResult] = await Promise.all([
          computeWorkingTreeChanges({
            rootHandle,
            rootPath: entry.root.resolved.rootPath,
            gitRunner,
            countUntrackedFile: async () => ({ added: null, removed: null, binary: false }),
            deadlineMs,
            maxEntries,
            signal,
          }),
          gitRunner.run(
            ["symbolic-ref", "--quiet", "--short", "HEAD"],
            entry.root.resolved.rootPath,
            {
              timeoutMs: Math.min(deadlineMs, 4_000),
              signal,
            },
          ),
        ]);

        if (entry.disposed || signal.aborted) return;

        if (branchResult.ok) {
          const nextBranch = branchResult.stdout.trim() || null;
          if (
            entry.hasBaseline &&
            entry.lastBranch !== undefined &&
            nextBranch !== entry.lastBranch
          ) {
            gitMetaChanged = true;
            branchUpdate = nextBranch;
          }
          entry.lastBranch = nextBranch;
        }

        if (changesResult.ok) {
          const snapshot = changesResult.snapshot;
          if (!snapshotsEqual(entry.lastSnapshot, snapshot)) {
            emitChanges(entry, snapshot);
            if (entry.hasBaseline) {
              changesChanged = true;
            }
          }

          const nextByPath = new Map<string, FilesChangeEntry>();
          for (const item of snapshot.entries) {
            nextByPath.set(item.path, item);
          }

          if (entry.hasBaseline) {
            for (const [path, nextItem] of nextByPath) {
              const prevItem = entry.lastEntriesByPath.get(path);
              if (!prevItem) {
                fileChanges.set(
                  path,
                  nextItem.status === "deleted"
                    ? "delete"
                    : nextItem.status === "added"
                      ? "create"
                      : "update",
                );
              } else if (!changeEntriesEqual(prevItem, nextItem)) {
                fileChanges.set(path, nextItem.status === "deleted" ? "delete" : "update");
              }
            }
            for (const path of entry.lastEntriesByPath.keys()) {
              if (!nextByPath.has(path)) {
                fileChanges.set(path, "update");
              }
            }
          }

          entry.lastEntriesByPath = nextByPath;
        } else if (changesResult.reason !== "aborted") {
          const degraded = buildUnavailableSnapshot(
            rootHandle,
            entry.lastSnapshot,
            changesResult.reason,
          );
          if (!snapshotsEqual(entry.lastSnapshot, degraded)) {
            emitChanges(entry, degraded);
          }
        }
      }

      // Re-read currently open watched files to catch edits/deletions even on already-modified files.
      const openPaths = collectVisibleOpenFiles(entry);
      const openPathSet = new Set(openPaths);
      for (const trackedPath of Array.from(entry.openFileFingerprints.keys())) {
        if (!openPathSet.has(trackedPath)) {
          entry.openFileFingerprints.delete(trackedPath);
        }
      }

      for (const relPath of openPaths) {
        if (entry.disposed || signal.aborted) return;
        const fp = await fingerprintRemoteFile(machine, entry.root, relPath, signal);
        if (entry.disposed || signal.aborted || fp === undefined) continue;
        const prevFp = entry.openFileFingerprints.get(relPath);
        entry.openFileFingerprints.set(relPath, fp);
        if (prevFp !== undefined && prevFp !== fp) {
          fileChanges.set(relPath, fp === "missing" ? "delete" : "update");
          changesChanged = true;
        }
      }

      entry.hasBaseline = true;

      if (fileChanges.size > 0 || gitMetaChanged || changesChanged) {
        const sortedFiles: FilesWatchFileChange[] = [...fileChanges.entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .slice(0, FILES_WATCH_MAX_FILES_PER_EVENT)
          .map(([path, kind]) => ({ path, kind }));
        const dirSet = new Set<string>();
        for (const change of sortedFiles) {
          dirSet.add(parentRelativeDir(change.path));
        }
        const dirs = [...dirSet].sort().slice(0, FILES_WATCH_MAX_DIRS_PER_EVENT);
        const overflow =
          fileChanges.size > FILES_WATCH_MAX_FILES_PER_EVENT ||
          dirSet.size > FILES_WATCH_MAX_DIRS_PER_EVENT;

        entry.seq += 1;
        emitWatch(entry, {
          rootHandle,
          rootPath: entry.root.resolved.rootPath,
          seq: entry.seq,
          dirs,
          files: sortedFiles,
          gitMetaChanged,
          changesChanged: changesChanged || sortedFiles.length > 0 || gitMetaChanged,
          ...(branchUpdate !== undefined ? { branch: branchUpdate } : {}),
          ...(overflow ? { overflow: true } : {}),
        });
      }
    } finally {
      if (entry.inFlight === controller) {
        entry.inFlight = undefined;
      }
      if (!entry.disposed && hasVisibleSubscriber(entry)) {
        scheduleNextTick(entry);
      }
    }
  }

  function getOrCreateRoot(root: ManagedFilesRoot): ActiveRemoteRoot {
    const key = canonicalWorktreeRootKey(root.resolved);
    let entry = roots.get(key);
    if (!entry || entry.disposed) {
      entry = {
        key,
        root,
        watchSubs: new Set(),
        changesSubs: new Set(),
        openFileFingerprints: new Map(),
        lastSnapshot: undefined,
        lastEntriesByPath: new Map(),
        lastBranch: root.resolved.branch,
        hasBaseline: false,
        seq: 0,
        timer: undefined,
        inFlight: undefined,
        disposed: false,
      };
      roots.set(key, entry);
    }
    return entry;
  }

  return {
    watch(clientId, root, listener, initialVisible, signal): FilesRootWatchSubscription {
      if (signal.aborted) {
        return { unsubscribe() {} };
      }
      if (!clientVisibility.has(clientId)) {
        clientVisibility.set(clientId, initialVisible);
      }
      const entry = getOrCreateRoot(root);
      const record: WatchSubRecord = { clientId, listener };
      entry.watchSubs.add(record);

      let active = true;
      const cleanup = (): void => {
        if (!active) return;
        active = false;
        signal.removeEventListener("abort", cleanup);
        entry.watchSubs.delete(record);
        reconcilePollingState(entry);
      };
      signal.addEventListener("abort", cleanup, { once: true });

      reconcilePollingState(entry);
      return { unsubscribe: cleanup };
    },

    observeChanges(clientId, root, listener, initialVisible, signal): FilesChangesSubscription {
      if (signal.aborted) {
        return { unsubscribe() {} };
      }
      if (!clientVisibility.has(clientId)) {
        clientVisibility.set(clientId, initialVisible);
      }
      const entry = getOrCreateRoot(root);
      const record: ChangesSubRecord = { clientId, listener };
      entry.changesSubs.add(record);

      let active = true;
      const cleanup = (): void => {
        if (!active) return;
        active = false;
        signal.removeEventListener("abort", cleanup);
        entry.changesSubs.delete(record);
        reconcilePollingState(entry);
      };
      signal.addEventListener("abort", cleanup, { once: true });

      if (entry.lastSnapshot) {
        const cached = entry.lastSnapshot;
        queueMicrotask(() => {
          if (active && !entry.disposed && entry.changesSubs.has(record)) {
            try {
              listener(cached);
            } catch {
              // Isolate initial cached snapshot delivery errors.
            }
          }
        });
      }

      reconcilePollingState(entry);
      return { unsubscribe: cleanup };
    },

    setClientVisibility(clientId, visible): void {
      const prev = clientVisibility.get(clientId);
      clientVisibility.set(clientId, visible);
      if (prev === visible) return;
      for (const entry of Array.from(roots.values())) {
        reconcilePollingState(entry);
      }
    },

    setClientOpenFiles(clientId, rootHandle, paths): void {
      const validPaths: string[] = [];
      for (const raw of paths) {
        const checked = validateRelativePath(raw);
        if (checked.ok && checked.path.length > 0) {
          validPaths.push(checked.path);
        }
      }
      let byRoot = clientOpenFiles.get(clientId);
      if (validPaths.length === 0) {
        byRoot?.delete(rootHandle);
        if (byRoot && byRoot.size === 0) {
          clientOpenFiles.delete(clientId);
        }
        return;
      }
      if (!byRoot) {
        byRoot = new Map();
        clientOpenFiles.set(clientId, byRoot);
      }
      byRoot.set(rootHandle, validPaths);
    },

    detachClient(clientId): void {
      clientVisibility.delete(clientId);
      clientOpenFiles.delete(clientId);
      for (const entry of Array.from(roots.values())) {
        for (const sub of Array.from(entry.watchSubs)) {
          if (sub.clientId === clientId) entry.watchSubs.delete(sub);
        }
        for (const sub of Array.from(entry.changesSubs)) {
          if (sub.clientId === clientId) entry.changesSubs.delete(sub);
        }
        reconcilePollingState(entry);
      }
    },

    onEvent(listener): () => void {
      passiveListeners.add(listener);
      return () => {
        passiveListeners.delete(listener);
      };
    },

    activeRootCount(): number {
      return roots.size;
    },

    pollingRootCount(): number {
      let count = 0;
      for (const entry of roots.values()) {
        if (!entry.disposed && hasVisibleSubscriber(entry)) {
          count += 1;
        }
      }
      return count;
    },

    closeAll(): void {
      for (const entry of Array.from(roots.values())) {
        releaseEntry(entry);
      }
      clientVisibility.clear();
      clientOpenFiles.clear();
    },
  };
}
