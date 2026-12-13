import type { CoreMachineTarget } from "@sigo/environment/server";

import {
  FILES_WATCH_MAX_DIRS_PER_EVENT,
  FILES_WATCH_MAX_FILES_PER_EVENT,
  parentRelativeDir,
  type FilesChangeEntry,
  type FilesWatchEventKind,
  type FilesWatchFileChange,
} from "../contract.ts";
import { computeWorkingTreeChanges } from "./git-changes.ts";
import { createMachineGitRunner } from "./machine-worktree-source.ts";
import {
  buildUnavailableSnapshot,
  changeEntriesEqual,
  fingerprintRemoteFile,
  snapshotsEqual,
} from "./remote-poller-fingerprint.ts";
import type { RemoteFilesPollerOptions } from "./remote-poller-types.ts";
import type { ActiveRemoteRoot } from "./remote-poller-types.ts";

// One single-flight remote poll cycle (ADR-0038, SIGO-427).

export interface RemotePollCycleDeps {
  readonly options: RemoteFilesPollerOptions;
  readonly deadlineMs: number;
  readonly maxEntries: number;
  readonly hasVisibleSubscriber: (entry: ActiveRemoteRoot) => boolean;
  readonly collectVisibleOpenFiles: (entry: ActiveRemoteRoot) => readonly string[];
  readonly emitChanges: (
    entry: ActiveRemoteRoot,
    snapshot: import("../contract.ts").FilesChangesSnapshot,
  ) => void;
  readonly emitWatch: (
    entry: ActiveRemoteRoot,
    notification: import("./local-worktree-watcher.ts").FilesWatchNotification,
  ) => void;
  readonly scheduleNextTick: (entry: ActiveRemoteRoot) => void;
}

export async function runPollCycle(
  entry: ActiveRemoteRoot,
  deps: RemotePollCycleDeps,
): Promise<void> {
  if (entry.disposed || entry.inFlight || !deps.hasVisibleSubscriber(entry)) return;
  const controller = new AbortController();
  entry.inFlight = controller;
  const signal = controller.signal;
  const rootHandle = entry.root.info.handle;
  const machineId = entry.root.resolved.machineId;

  try {
    let machine: CoreMachineTarget | undefined;
    if (machineId) {
      try {
        machine = await deps.options.resolveMachine(machineId, signal);
      } catch {
        machine = undefined;
      }
    }

    if (entry.disposed || signal.aborted) return;

    if (!machine || machine.state !== "connected") {
      const degraded = buildUnavailableSnapshot(rootHandle, entry.lastSnapshot, "failed");
      if (!snapshotsEqual(entry.lastSnapshot, degraded)) {
        deps.emitChanges(entry, degraded);
      }
      return;
    }

    const fileChanges = new Map<string, FilesWatchEventKind>();
    let gitMetaChanged = false;
    let changesChanged = false;
    let branchUpdate: string | null | undefined;

    if (entry.root.resolved.kind === "git" && entry.root.scopedFilePath === undefined) {
      const gitRunner = createMachineGitRunner(machine, {
        timeoutSeconds: Math.max(1, Math.ceil(deps.deadlineMs / 1000)),
      });

      const [changesResult, branchResult] = await Promise.all([
        computeWorkingTreeChanges({
          rootHandle,
          rootPath: entry.root.resolved.rootPath,
          gitRunner,
          countUntrackedFile: async () => ({ added: null, removed: null, binary: false }),
          deadlineMs: deps.deadlineMs,
          maxEntries: deps.maxEntries,
          signal,
        }),
        gitRunner.run(
          ["symbolic-ref", "--quiet", "--short", "HEAD"],
          entry.root.resolved.rootPath,
          {
            timeoutMs: Math.min(deps.deadlineMs, 4_000),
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
          deps.emitChanges(entry, snapshot);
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
          deps.emitChanges(entry, degraded);
        }
      }
    }

    // Re-read currently open watched files to catch edits/deletions even on already-modified files.
    const openPaths = deps.collectVisibleOpenFiles(entry);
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
      deps.emitWatch(entry, {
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
    if (!entry.disposed && deps.hasVisibleSubscriber(entry)) {
      deps.scheduleNextTick(entry);
    }
  }
}
