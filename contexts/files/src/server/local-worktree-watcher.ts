import { relative } from "node:path";

import parcelWatcher from "@parcel/watcher";
import { createReadOnlyGitRunner, type ReadOnlyGitRunner } from "@sigo/environment/server";

import {
  FILES_WATCH_COALESCE_MS,
  FILES_WATCH_MAX_DIRS_PER_EVENT,
  FILES_WATCH_MAX_FILES_PER_EVENT,
  parentRelativeDir,
  validateRelativePath,
  type FilesWatchEventKind,
  type FilesWatchFileChange,
} from "../contract.ts";
import type { ManagedFilesRoot } from "./files-reader.ts";
import { FilesServiceError } from "./worktree-source.ts";

// Local recursive worktree watcher built on `@parcel/watcher` (ADR-0038, SIGO-423):
// - One recursive OS subscription per watched canonical root path, reference-counted across clients.
// - Releases immediately when the last client leaves; passive server hooks (`onEvent`) do not retain watchers.
// - Ignores `.git/objects`, `.git/logs`, and ignored directories reported by hardened `git ls-files --others --ignored --exclude-standard --directory`.
// - Keeps `.git/index`, `HEAD`, and `refs/` so `git commit`, `checkout`, and `stash` trigger `gitMetaChanged` (and branch refresh).
// - Coalesces bursts into ordered per-directory notices and file change deltas.

export interface FilesWatchNotification {
  readonly rootHandle: string;
  readonly rootPath: string;
  readonly seq: number;
  readonly dirs: readonly string[];
  readonly files: readonly FilesWatchFileChange[];
  readonly gitMetaChanged: boolean;
  readonly changesChanged: boolean;
  readonly branch?: string | null | undefined;
  readonly overflow?: boolean | undefined;
}

export type FilesWatchListener = (notification: FilesWatchNotification) => void;

export interface FilesRootWatchSubscription {
  unsubscribe(): void;
}

export interface FilesWatcher {
  watch(
    root: ManagedFilesRoot,
    listener: FilesWatchListener,
    signal: AbortSignal,
  ): Promise<FilesRootWatchSubscription>;
  /**
   * Register a passive server-side observer (e.g. working-tree status invalidation, search index
   * invalidation, agent write attribution) that receives notifications for actively watched roots
   * without incrementing client reference counts.
   */
  onEvent(listener: FilesWatchListener): () => void;
  /**
   * Register a passive callback fired when a watched canonical root path has no remaining client
   * listeners and its OS subscription is released (e.g. evicting cached search indices).
   */
  onRootReleased?(listener: (rootPath: string) => void): () => void;
  /** Number of active OS-level subscriptions (one per watched canonical root path). */
  activeRootCount(): number;
  /** Current client listener reference count for a canonical root path (0 when released). */
  listenerCount(rootPath: string): number;
  /** Release all active OS subscriptions immediately (e.g. Host daemon shutdown). */
  closeAll(): Promise<void>;
}

export interface LocalFilesWatcherOptions {
  readonly gitRunner?: ReadOnlyGitRunner | undefined;
  /** Coalescing window in milliseconds (defaults to `FILES_WATCH_COALESCE_MS`). */
  readonly coalesceMs?: number | undefined;
  readonly maxDirsPerEvent?: number | undefined;
  readonly maxFilesPerEvent?: number | undefined;
}

interface RawWatchEvent {
  readonly path: string;
  readonly type: FilesWatchEventKind;
}

interface ActiveRootEntry {
  readonly rootHandle: string;
  readonly rootPath: string;
  readonly kind: "git" | "directory";
  readonly listeners: Set<FilesWatchListener>;
  readonly ignoredDirs: Set<string>;
  readonly pendingDirs: Set<string>;
  readonly pendingFiles: Map<string, FilesWatchEventKind>;
  pendingGitMeta: boolean;
  pendingHeadChanged: boolean;
  pendingOverflow: boolean;
  seq: number;
  coalesceTimer: ReturnType<typeof setTimeout> | undefined;
  flushChain: Promise<void>;
  subscription: parcelWatcher.AsyncSubscription | undefined;
  readonly startupAbort: AbortController;
  startPromise: Promise<void>;
  disposed: boolean;
}

const GLOB_META_RE = /[*?[\]{}()!]/;

function toPosixRelative(rootPath: string, absolutePath: string): string | undefined {
  const rel = relative(rootPath, absolutePath);
  if (rel.length === 0 || rel === ".") return undefined;
  const posix = rel.replaceAll("\\", "/");
  if (posix.startsWith("../") || posix === ".." || posix.startsWith("/")) return undefined;
  const checked = validateRelativePath(posix);
  return checked.ok ? checked.path : undefined;
}

function isInsideIgnoredDir(relPath: string, ignoredDirs: ReadonlySet<string>): boolean {
  for (const dir of ignoredDirs) {
    if (relPath === dir || relPath.startsWith(`${dir}/`)) return true;
  }
  return false;
}

function classifyGitPath(relPath: string): "head" | "meta" | "ignore" {
  if (
    relPath === ".git" ||
    relPath === ".git/objects" ||
    relPath.startsWith(".git/objects/") ||
    relPath === ".git/logs" ||
    relPath.startsWith(".git/logs/") ||
    relPath.endsWith(".lock")
  ) {
    return "ignore";
  }
  if (relPath === ".git/HEAD") return "head";
  if (
    relPath === ".git/index" ||
    relPath === ".git/packed-refs" ||
    relPath.startsWith(".git/refs/") ||
    relPath === ".git/MERGE_HEAD" ||
    relPath === ".git/REBASE_HEAD" ||
    relPath === ".git/CHERRY_PICK_HEAD" ||
    relPath === ".git/ORIG_HEAD"
  ) {
    return "meta";
  }
  return "ignore";
}

function mergeEventKind(
  previous: FilesWatchEventKind | undefined,
  next: FilesWatchEventKind,
): FilesWatchEventKind {
  if (!previous) return next;
  if (previous === "create" && next === "update") return "create";
  if (previous === "delete" && next === "create") return "update";
  return next;
}

async function resolveIgnoredDirectories(
  git: ReadOnlyGitRunner,
  rootPath: string,
  signal: AbortSignal,
): Promise<readonly string[]> {
  const result = await git.run(
    ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"],
    rootPath,
    { signal },
  );
  if (!result.ok) {
    if (result.reason === "aborted") {
      throw new FilesServiceError("cancelled", "Operation cancelled.");
    }
    // Non-fatal fallback: continue watching with `.git/objects` and `.git/logs` ignored.
    return [];
  }
  const dirs: string[] = [];
  for (const rawEntry of result.stdout.split("\0")) {
    if (!rawEntry.endsWith("/")) continue;
    const trimmed = rawEntry.slice(0, -1);
    const checked = validateRelativePath(trimmed);
    if (checked.ok && checked.path.length > 0) {
      dirs.push(checked.path);
    }
  }
  return dirs;
}

async function readCurrentBranch(git: ReadOnlyGitRunner, rootPath: string): Promise<string | null> {
  const result = await git.run(["symbolic-ref", "--quiet", "--short", "HEAD"], rootPath, {
    timeoutMs: 2_000,
  });
  if (result.ok) {
    const branch = result.stdout.trim();
    return branch.length > 0 ? branch : null;
  }
  return null;
}

/** Create a local `@parcel/watcher`-backed `FilesWatcher` with per-root reference counting. */
export function createLocalFilesWatcher(options: LocalFilesWatcherOptions = {}): FilesWatcher {
  const git = options.gitRunner ?? createReadOnlyGitRunner();
  const coalesceMs = options.coalesceMs ?? FILES_WATCH_COALESCE_MS;
  const maxDirs = options.maxDirsPerEvent ?? FILES_WATCH_MAX_DIRS_PER_EVENT;
  const maxFiles = options.maxFilesPerEvent ?? FILES_WATCH_MAX_FILES_PER_EVENT;

  const entries = new Map<string, ActiveRootEntry>();
  const releasing = new Map<string, Promise<void>>();
  const passiveListeners = new Set<FilesWatchListener>();
  const releaseListeners = new Set<(rootPath: string) => void>();

  function emitNotification(entry: ActiveRootEntry, notification: FilesWatchNotification): void {
    if (entry.disposed) return;
    for (const listener of Array.from(entry.listeners)) {
      if (entry.disposed || !entry.listeners.has(listener)) continue;
      try {
        listener(notification);
      } catch {
        // Isolate misbehaving client listener so other subscribers keep receiving watch events.
      }
    }
    for (const listener of Array.from(passiveListeners)) {
      try {
        listener(notification);
      } catch {
        // Isolate passive server hook failures from watch delivery.
      }
    }
  }

  function flushPending(entry: ActiveRootEntry): void {
    entry.coalesceTimer = undefined;
    if (entry.disposed) return;

    const dirs = [...entry.pendingDirs].sort();
    const files: FilesWatchFileChange[] = [...entry.pendingFiles.entries()]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([path, kind]) => ({ path, kind }));
    const gitMetaChanged = entry.pendingGitMeta;
    const headChanged = entry.pendingHeadChanged;
    const overflow = entry.pendingOverflow;

    entry.pendingDirs.clear();
    entry.pendingFiles.clear();
    entry.pendingGitMeta = false;
    entry.pendingHeadChanged = false;
    entry.pendingOverflow = false;

    if (dirs.length === 0 && files.length === 0 && !gitMetaChanged && !overflow) {
      return;
    }

    const changesChanged = files.length > 0 || gitMetaChanged || overflow;

    // Serialize emission per root so async HEAD branch reads never invert `seq` ordering.
    entry.flushChain = entry.flushChain.then(async () => {
      if (entry.disposed) return;
      const branch =
        headChanged && entry.kind === "git"
          ? await readCurrentBranch(git, entry.rootPath)
          : undefined;
      if (entry.disposed) return;
      entry.seq += 1;
      const notification: FilesWatchNotification = {
        rootHandle: entry.rootHandle,
        rootPath: entry.rootPath,
        seq: entry.seq,
        dirs,
        files,
        gitMetaChanged,
        changesChanged,
        ...(headChanged && entry.kind === "git" ? { branch } : {}),
        ...(overflow ? { overflow: true } : {}),
      };
      emitNotification(entry, notification);
    });
  }

  function scheduleFlush(entry: ActiveRootEntry): void {
    if (entry.disposed || entry.coalesceTimer !== undefined) return;
    entry.coalesceTimer = setTimeout(() => flushPending(entry), coalesceMs);
  }

  function ingestRawEvents(entry: ActiveRootEntry, events: readonly RawWatchEvent[]): void {
    if (entry.disposed || events.length === 0) return;
    let dirty = false;

    for (const raw of events) {
      const relPath = toPosixRelative(entry.rootPath, raw.path);
      if (!relPath) continue;

      if (relPath === ".git" || relPath.startsWith(".git/")) {
        const gitClass = classifyGitPath(relPath);
        if (gitClass === "head") {
          entry.pendingGitMeta = true;
          entry.pendingHeadChanged = true;
          dirty = true;
        } else if (gitClass === "meta") {
          entry.pendingGitMeta = true;
          dirty = true;
        }
        continue;
      }

      if (isInsideIgnoredDir(relPath, entry.ignoredDirs)) {
        continue;
      }

      dirty = true;
      const parent = parentRelativeDir(relPath);
      if (!entry.pendingDirs.has(parent)) {
        if (entry.pendingDirs.size < maxDirs) {
          entry.pendingDirs.add(parent);
        } else {
          entry.pendingOverflow = true;
        }
      }

      const existing = entry.pendingFiles.get(relPath);
      if (existing !== undefined) {
        entry.pendingFiles.set(relPath, mergeEventKind(existing, raw.type));
      } else if (entry.pendingFiles.size < maxFiles) {
        entry.pendingFiles.set(relPath, raw.type);
      } else {
        entry.pendingOverflow = true;
      }
    }

    if (dirty) {
      scheduleFlush(entry);
    }
  }

  function releaseEntry(entry: ActiveRootEntry): Promise<void> {
    if (entry.disposed) {
      return releasing.get(entry.rootPath) ?? Promise.resolve();
    }
    entry.disposed = true;
    entry.startupAbort.abort();
    if (entry.coalesceTimer !== undefined) {
      clearTimeout(entry.coalesceTimer);
      entry.coalesceTimer = undefined;
    }
    entry.listeners.clear();
    if (entries.get(entry.rootPath) === entry) {
      entries.delete(entry.rootPath);
      for (const listener of Array.from(releaseListeners)) {
        try {
          listener(entry.rootPath);
        } catch {
          // Isolate passive release hook failures from watcher teardown.
        }
      }
    }
    const subscription = entry.subscription;
    entry.subscription = undefined;
    const stopPromise = (
      subscription
        ? subscription.unsubscribe().catch(() => {
            // Non-fatal teardown error on OS watcher release.
          })
        : Promise.resolve()
    ).finally(() => {
      if (releasing.get(entry.rootPath) === stopPromise) {
        releasing.delete(entry.rootPath);
      }
    });
    releasing.set(entry.rootPath, stopPromise);
    return stopPromise;
  }

  function detachListener(entry: ActiveRootEntry, listener: FilesWatchListener): void {
    entry.listeners.delete(listener);
    if (entry.listeners.size === 0) {
      void releaseEntry(entry);
    }
  }

  async function startEntrySubscription(
    entry: ActiveRootEntry,
    startupAbort: AbortController,
  ): Promise<void> {
    const priorRelease = releasing.get(entry.rootPath);
    if (priorRelease) {
      await priorRelease;
    }
    if (entry.disposed) return;

    const nativeIgnore: string[] = [];
    if (entry.kind === "git") {
      nativeIgnore.push(".git/objects", ".git/logs");
      const ignoredDirs = await resolveIgnoredDirectories(git, entry.rootPath, startupAbort.signal);
      for (const dir of ignoredDirs) {
        entry.ignoredDirs.add(dir);
        // Pass plain paths (without glob metacharacters) so `@parcel/watcher` uses native O(1) ignorePaths.
        if (!GLOB_META_RE.test(dir)) {
          nativeIgnore.push(dir);
        }
      }
    }

    if (entry.disposed) return;

    let subscription: parcelWatcher.AsyncSubscription;
    try {
      subscription = await parcelWatcher.subscribe(
        entry.rootPath,
        (error, rawEvents) => {
          if (error || entry.disposed) return;
          ingestRawEvents(entry, rawEvents);
        },
        nativeIgnore.length > 0 ? { ignore: nativeIgnore } : {},
      );
    } catch {
      throw new FilesServiceError("unavailable", "Could not start filesystem watcher.");
    }

    if (entry.disposed) {
      await subscription.unsubscribe().catch(() => {
        // Subscription was cancelled while starting; ignore teardown errors.
      });
      return;
    }

    entry.subscription = subscription;
  }

  return {
    async watch(root, listener, signal): Promise<FilesRootWatchSubscription> {
      if (root.resolved.isRemoteMachine) {
        throw new FilesServiceError(
          "remote_machine_unsupported",
          "File watching is not available on remote machines.",
        );
      }
      if (signal.aborted) {
        throw new FilesServiceError("cancelled", "Operation cancelled.");
      }

      const rootPath = root.resolved.rootPath;
      let entry = entries.get(rootPath);
      if (!entry || entry.disposed) {
        const startupAbort = new AbortController();
        const created: ActiveRootEntry = {
          rootHandle: root.info.handle,
          rootPath,
          kind: root.resolved.kind,
          listeners: new Set(),
          ignoredDirs: new Set(),
          pendingDirs: new Set(),
          pendingFiles: new Map(),
          pendingGitMeta: false,
          pendingHeadChanged: false,
          pendingOverflow: false,
          seq: 0,
          coalesceTimer: undefined,
          flushChain: Promise.resolve(),
          subscription: undefined,
          startupAbort,
          startPromise: Promise.resolve(),
          disposed: false,
        };
        entries.set(rootPath, created);
        created.startPromise = startEntrySubscription(created, startupAbort).catch((error) => {
          if (!created.disposed) {
            void releaseEntry(created);
          }
          throw error;
        });
        entry = created;
      }

      entry.listeners.add(listener);

      let active = true;
      const cleanup = (): void => {
        if (!active) return;
        active = false;
        detachListener(entry, listener);
      };

      const onAbort = (): void => {
        cleanup();
      };
      signal.addEventListener("abort", onAbort, { once: true });

      try {
        await entry.startPromise;
      } catch (error) {
        signal.removeEventListener("abort", onAbort);
        cleanup();
        if (signal.aborted) {
          throw new FilesServiceError("cancelled", "Operation cancelled.");
        }
        throw error;
      }
      signal.removeEventListener("abort", onAbort);

      if (signal.aborted || !active || entry.disposed) {
        cleanup();
        throw new FilesServiceError("cancelled", "Operation cancelled.");
      }

      return {
        unsubscribe: cleanup,
      };
    },

    onEvent(listener): () => void {
      passiveListeners.add(listener);
      return () => {
        passiveListeners.delete(listener);
      };
    },

    onRootReleased(listener): () => void {
      releaseListeners.add(listener);
      return () => {
        releaseListeners.delete(listener);
      };
    },

    activeRootCount(): number {
      return entries.size;
    },

    listenerCount(rootPath): number {
      return entries.get(rootPath)?.listeners.size ?? 0;
    },

    async closeAll(): Promise<void> {
      const pendingReleases = Array.from(entries.values(), (entry) => releaseEntry(entry));
      await Promise.all(pendingReleases);
      await Promise.all(releasing.values());
    },
  };
}
