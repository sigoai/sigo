import {
  FILES_CHANGES_DEADLINE_MS,
  FILES_CHANGES_MAX_ENTRIES,
  FILES_REMOTE_POLL_INTERVAL_MS,
  validateRelativePath,
} from "../contract.ts";
import type { FilesChangesSubscription } from "./files-changes-tracker.ts";
import type { ManagedFilesRoot } from "./files-reader.ts";
import type {
  FilesRootWatchSubscription,
  FilesWatchListener as FilesWatchListenerType,
  FilesWatchNotification,
} from "./local-worktree-watcher.ts";
import { runPollCycle } from "./remote-poller-cycle.ts";
import type {
  ActiveRemoteRoot,
  ChangesSubRecord,
  RemoteFilesPoller,
  RemoteFilesPollerOptions,
  RemotePollerClientId,
  WatchSubRecord,
} from "./remote-poller-types.ts";
import { canonicalWorktreeRootKey } from "./worktree-source.ts";

export type {
  RemoteFilesPoller,
  RemoteFilesPollerOptions,
  RemotePollerClientId,
} from "./remote-poller-types.ts";

// Single-flight 2 s poller for remote `hc machine` roots (ADR-0038, SIGO-427):
// - No `@parcel/watcher`; polls working-tree changes, branch, and open watched files every 2 s.
// - Runs ONLY while >= 1 client watches the root AND >= 1 watching client reports `visible: true`.
// - Stops immediately (clears timer + aborts in-flight RPCs) when all clients leave or become hidden.
// - Remote machine disconnects degrade only that machine's roots (never affecting local or other remote roots).

function emitChanges(
  entry: ActiveRemoteRoot,
  snapshot: import("../contract.ts").FilesChangesSnapshot,
): void {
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

export function createRemoteFilesPoller(options: RemoteFilesPollerOptions): RemoteFilesPoller {
  const pollIntervalMs = options.pollIntervalMs ?? FILES_REMOTE_POLL_INTERVAL_MS;
  const deadlineMs = options.deadlineMs ?? FILES_CHANGES_DEADLINE_MS;
  const maxEntries = options.maxEntries ?? FILES_CHANGES_MAX_ENTRIES;

  const roots = new Map<string, ActiveRemoteRoot>();
  const clientVisibility = new Map<RemotePollerClientId, boolean>();
  const clientOpenFiles = new Map<RemotePollerClientId, Map<string, readonly string[]>>();
  const passiveListeners = new Set<FilesWatchListenerType>();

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
      void runCycle(entry);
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
      void runCycle(entry);
    }
  }

  function runCycle(entry: ActiveRemoteRoot): Promise<void> {
    return runPollCycle(entry, {
      options,
      deadlineMs,
      maxEntries,
      hasVisibleSubscriber,
      collectVisibleOpenFiles,
      emitChanges,
      emitWatch,
      scheduleNextTick,
    });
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
