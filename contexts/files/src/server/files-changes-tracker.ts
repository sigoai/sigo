import { createReadOnlyGitRunner, type ReadOnlyGitRunner } from "@sigo/environment/server";

import {
  FILES_CHANGES_DEADLINE_MS,
  FILES_CHANGES_DEBOUNCE_MS,
  FILES_CHANGES_MAX_ENTRIES,
  FILES_CHANGES_MIN_INTERVAL_MS,
  type FilesChangesSnapshot,
} from "../contract.ts";
import type { ManagedFilesRoot } from "./files-reader.ts";
import { computeWorkingTreeChanges } from "./git-changes.ts";
import type { FilesRootWatchSubscription, FilesWatcher } from "./local-worktree-watcher.ts";

// Demand-driven, shared per-root working-tree changes tracker (ADR-0038, SIGO-422):
// - Computes status + numstat ONLY while >= 1 client observes a Git root.
// - Shares one computation and cached snapshot across all clients observing the same canonical root.
// - Enforces single-flight per root, 300 ms trailing debounce on watcher events, and <= 1 run/sec.
// - Preserves the last known change set with `unavailable: true` on timeout or Git failure.
// - Releases watcher subscriptions, timers, and in-flight runs immediately when the last client leaves.

export type FilesChangesListener = (snapshot: FilesChangesSnapshot) => void;

export interface FilesChangesSubscription {
  unsubscribe(): void;
}

export interface FilesChangesTrackerOptions {
  readonly watcher?: FilesWatcher | undefined;
  readonly gitRunner?: ReadOnlyGitRunner | undefined;
  readonly deadlineMs?: number | undefined;
  readonly debounceMs?: number | undefined;
  readonly minIntervalMs?: number | undefined;
  readonly maxEntries?: number | undefined;
  readonly now?: (() => number) | undefined;
}

export interface FilesChangesTracker {
  observe(
    root: ManagedFilesRoot,
    listener: FilesChangesListener,
    signal: AbortSignal,
  ): FilesChangesSubscription;
  /** Number of actively observed canonical roots. */
  activeRootCount(): number;
  /** Number of active client observers for a canonical root path (0 when released). */
  observerCount(rootPath: string): number;
  /** Release all active observers, timers, watcher refs, and in-flight computations immediately. */
  closeAll(): void;
}

interface ActiveChangesEntry {
  readonly rootHandle: string;
  readonly rootPath: string;
  readonly kind: "git" | "directory";
  readonly isRemoteMachine: boolean;
  readonly listeners: Set<FilesChangesListener>;
  readonly lifecycleAbort: AbortController;
  watchSub: FilesRootWatchSubscription | undefined;
  latestSnapshot: FilesChangesSnapshot | undefined;
  inFlight: AbortController | undefined;
  rerunAfterFlight: boolean;
  debounceTimer: ReturnType<typeof setTimeout> | undefined;
  rateLimitTimer: ReturnType<typeof setTimeout> | undefined;
  lastRunStartedAt: number | null;
  disposed: boolean;
}

function emptyNonGitSnapshot(rootHandle: string): FilesChangesSnapshot {
  return {
    root: rootHandle,
    isGitRepo: false,
    entries: [],
    summary: { fileCount: 0, added: 0, removed: 0 },
    unavailable: false,
  };
}

function emptyUnavailableSnapshot(
  rootHandle: string,
  reason: "timeout" | "failed",
): FilesChangesSnapshot {
  return {
    root: rootHandle,
    isGitRepo: true,
    entries: [],
    summary: { fileCount: 0, added: 0, removed: 0 },
    unavailable: true,
    unavailableReason: reason,
  };
}

export function createFilesChangesTracker(
  options: FilesChangesTrackerOptions = {},
): FilesChangesTracker {
  const gitRunner = options.gitRunner ?? createReadOnlyGitRunner();
  const deadlineMs = options.deadlineMs ?? FILES_CHANGES_DEADLINE_MS;
  const debounceMs = options.debounceMs ?? FILES_CHANGES_DEBOUNCE_MS;
  const minIntervalMs = options.minIntervalMs ?? FILES_CHANGES_MIN_INTERVAL_MS;
  const maxEntries = options.maxEntries ?? FILES_CHANGES_MAX_ENTRIES;
  const now = options.now ?? (() => Date.now());

  const entries = new Map<string, ActiveChangesEntry>();

  function emitSnapshot(entry: ActiveChangesEntry, snapshot: FilesChangesSnapshot): void {
    if (entry.disposed) return;
    entry.latestSnapshot = snapshot;
    for (const listener of Array.from(entry.listeners)) {
      if (entry.disposed || !entry.listeners.has(listener)) continue;
      try {
        listener(snapshot);
      } catch {
        // Isolate listener failures so other clients sharing this root keep receiving updates.
      }
    }
  }

  function clearTimers(entry: ActiveChangesEntry): void {
    if (entry.debounceTimer !== undefined) {
      clearTimeout(entry.debounceTimer);
      entry.debounceTimer = undefined;
    }
    if (entry.rateLimitTimer !== undefined) {
      clearTimeout(entry.rateLimitTimer);
      entry.rateLimitTimer = undefined;
    }
  }

  function releaseEntry(entry: ActiveChangesEntry): void {
    if (entry.disposed) return;
    entry.disposed = true;
    clearTimers(entry);
    entry.lifecycleAbort.abort();
    entry.inFlight?.abort();
    entry.inFlight = undefined;
    entry.watchSub?.unsubscribe();
    entry.watchSub = undefined;
    entry.listeners.clear();
    if (entries.get(entry.rootPath) === entry) {
      entries.delete(entry.rootPath);
    }
  }

  function requestRefresh(entry: ActiveChangesEntry): void {
    if (entry.disposed || entry.kind !== "git" || entry.isRemoteMachine) return;
    if (entry.inFlight) {
      entry.rerunAfterFlight = true;
      return;
    }
    if (entry.lastRunStartedAt !== null) {
      const elapsed = now() - entry.lastRunStartedAt;
      if (elapsed < minIntervalMs) {
        if (entry.rateLimitTimer === undefined) {
          const delay = Math.max(1, minIntervalMs - elapsed);
          entry.rateLimitTimer = setTimeout(() => {
            entry.rateLimitTimer = undefined;
            requestRefresh(entry);
          }, delay);
        }
        return;
      }
    }
    void runComputation(entry);
  }

  function scheduleDebouncedRefresh(entry: ActiveChangesEntry): void {
    if (entry.disposed || entry.kind !== "git" || entry.isRemoteMachine) return;
    if (entry.debounceTimer !== undefined) {
      clearTimeout(entry.debounceTimer);
    }
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = undefined;
      requestRefresh(entry);
    }, debounceMs);
  }

  async function runComputation(entry: ActiveChangesEntry): Promise<void> {
    if (entry.disposed || entry.inFlight) return;
    const controller = new AbortController();
    entry.inFlight = controller;
    entry.rerunAfterFlight = false;
    entry.lastRunStartedAt = now();

    const result = await computeWorkingTreeChanges({
      rootHandle: entry.rootHandle,
      rootPath: entry.rootPath,
      gitRunner,
      deadlineMs,
      maxEntries,
      signal: controller.signal,
    });

    if (entry.inFlight === controller) {
      entry.inFlight = undefined;
    }
    if (entry.disposed || controller.signal.aborted) {
      return;
    }

    if (result.ok) {
      emitSnapshot(entry, result.snapshot);
    } else if (result.reason !== "aborted") {
      const previous = entry.latestSnapshot;
      const fallback: FilesChangesSnapshot = previous
        ? {
            root: entry.rootHandle,
            isGitRepo: previous.isGitRepo,
            entries: previous.entries,
            summary: previous.summary,
            ...(previous.truncated ? { truncated: true } : {}),
            unavailable: true,
            unavailableReason: result.reason,
          }
        : emptyUnavailableSnapshot(entry.rootHandle, result.reason);
      emitSnapshot(entry, fallback);
    }

    if (!entry.disposed && entry.rerunAfterFlight) {
      entry.rerunAfterFlight = false;
      requestRefresh(entry);
    }
  }

  function attachWatcher(entry: ActiveChangesEntry, root: ManagedFilesRoot): void {
    if (!options.watcher || entry.kind !== "git" || entry.isRemoteMachine) return;
    void options.watcher
      .watch(
        root,
        (notice) => {
          if (entry.disposed || !notice.changesChanged) return;
          scheduleDebouncedRefresh(entry);
        },
        entry.lifecycleAbort.signal,
      )
      .then((sub) => {
        if (entry.disposed) {
          sub.unsubscribe();
          return;
        }
        entry.watchSub = sub;
      })
      .catch(() => {
        // Non-fatal: watcher unavailability leaves initial computation intact without crashing clients.
      });
  }

  return {
    observe(root, listener, signal): FilesChangesSubscription {
      if (signal.aborted) {
        return { unsubscribe() {} };
      }

      const rootPath = root.resolved.rootPath;
      let entry = entries.get(rootPath);
      const isFirst = !entry || entry.disposed;
      if (!entry || entry.disposed) {
        entry = {
          rootHandle: root.info.handle,
          rootPath,
          kind: root.resolved.kind,
          isRemoteMachine: root.resolved.isRemoteMachine,
          listeners: new Set(),
          lifecycleAbort: new AbortController(),
          watchSub: undefined,
          latestSnapshot:
            root.resolved.kind === "directory" ? emptyNonGitSnapshot(root.info.handle) : undefined,
          inFlight: undefined,
          rerunAfterFlight: false,
          debounceTimer: undefined,
          rateLimitTimer: undefined,
          lastRunStartedAt: null,
          disposed: false,
        };
        entries.set(rootPath, entry);
      }

      const targetEntry = entry;
      targetEntry.listeners.add(listener);

      let active = true;
      const cleanup = (): void => {
        if (!active) return;
        active = false;
        signal.removeEventListener("abort", cleanup);
        targetEntry.listeners.delete(listener);
        if (targetEntry.listeners.size === 0) {
          releaseEntry(targetEntry);
        }
      };

      signal.addEventListener("abort", cleanup, { once: true });

      if (targetEntry.latestSnapshot) {
        const cached = targetEntry.latestSnapshot;
        queueMicrotask(() => {
          if (active && !targetEntry.disposed && targetEntry.listeners.has(listener)) {
            try {
              listener(cached);
            } catch {
              // Isolate listener errors on initial cached snapshot delivery.
            }
          }
        });
      }

      if (isFirst && targetEntry.kind === "git" && !targetEntry.isRemoteMachine) {
        attachWatcher(targetEntry, root);
        requestRefresh(targetEntry);
      }

      return { unsubscribe: cleanup };
    },

    activeRootCount(): number {
      return entries.size;
    },

    observerCount(rootPath: string): number {
      return entries.get(rootPath)?.listeners.size ?? 0;
    },

    closeAll(): void {
      for (const entry of Array.from(entries.values())) {
        releaseEntry(entry);
      }
    },
  };
}
