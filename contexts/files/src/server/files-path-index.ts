import { createReadOnlyGitRunner, type ReadOnlyGitRunner } from "@sigo/environment/server";

import {
  collectAncestorDirs,
  FILES_SEARCH_CHUNK_SIZE,
  FILES_SEARCH_DEADLINE_MS,
  FILES_SEARCH_MAX_RESULTS,
  FILES_SEARCH_NON_REPO_MAX_DEPTH,
  FILES_SEARCH_NON_REPO_MAX_FILES,
  type FilesSearchEntry,
} from "../contract.ts";
import {
  buildGitPathIndex,
  buildNonRepoPathIndex,
  shouldInvalidateFromWatch,
} from "./files-path-index-build.ts";
import type { RootPathIndex } from "./files-path-index-build.ts";
import { estimateEntryBytes, matchIndexedPath, parseSearchQuery } from "./files-path-match.ts";
import type { ManagedFilesRoot } from "./files-reader.ts";
import type { FilesWatcher } from "./local-worktree-watcher.ts";
import { FilesServiceError } from "./worktree-source.ts";

// Per-root in-memory path index and streaming search service (ADR-0038, SIGO-425):
// - Git repos: indexed via hardened `git --no-optional-locks ls-files -z --cached --others --exclude-standard`.
// - Non-repo roots: bounded filesystem walk with depth + file limits, skipping `.git` and symlinked dirs.
// - Automatically invalidated via `FilesWatcher.onEvent` on create/delete/gitMetaChanged/overflow/`.gitignore`.
// - Evicted immediately via `FilesWatcher.onRootReleased` when a root is no longer watched.
// - Streams matched paths + sorted newly-introduced ancestor directories up to 2,000 hits with exact total count.

/** Target JSON header byte budget per streamed chunk (comfortably below 64 KiB `MAX_FILES_HEADER_BYTES`). */
const DEFAULT_MAX_CHUNK_HEADER_BYTES = 40 * 1024;
/** Check AbortSignal every N scanned entries for fast cancellation without loop overhead. */
const SCAN_ABORT_CHECK_STRIDE = 4_096;

export { matchIndexedPath } from "./files-path-match.ts";
export type { IndexedPathEntry } from "./files-path-index-build.ts";

interface InFlightBuild {
  readonly generation: number;
  readonly controller: AbortController;
  readonly promise: Promise<RootPathIndex>;
  waiters: number;
}

export interface FilesSearchChunkData {
  readonly root: string;
  readonly seq: number;
  readonly entries: readonly FilesSearchEntry[];
  readonly ancestors: readonly string[];
  readonly done: boolean;
  readonly totalMatches: number;
  readonly truncated: boolean;
  readonly indexTruncated?: boolean | undefined;
}

export interface FilesPathSearchOptions {
  readonly limit?: number | undefined;
}

export interface FilesPathIndexOptions {
  readonly watcher?: FilesWatcher | undefined;
  readonly gitRunner?: ReadOnlyGitRunner | undefined;
  readonly deadlineMs?: number | undefined;
  readonly nonRepoMaxFiles?: number | undefined;
  readonly nonRepoMaxDepth?: number | undefined;
  readonly chunkSize?: number | undefined;
  readonly maxChunkHeaderBytes?: number | undefined;
}

export interface FilesPathIndex {
  search(
    root: ManagedFilesRoot,
    query: string,
    options: FilesPathSearchOptions,
    signal: AbortSignal,
  ): AsyncIterable<FilesSearchChunkData>;
  /** Invalidate any cached or in-flight index for `rootPath` so the next search rebuilds fresh. */
  invalidate(rootPath: string): void;
  /** Number of canonical roots currently holding a cached in-memory path index. */
  indexedRootCount(): number;
  /** Whether a canonical root currently has a cached in-memory path index. */
  hasCachedIndex(rootPath: string): boolean;
  /** Clear all cached indices and abort all in-flight builds. */
  clear(): void;
  /** Detach watcher listeners and clear all cached indices. */
  dispose(): void;
}

export function createFilesPathIndex(options: FilesPathIndexOptions = {}): FilesPathIndex {
  const git = options.gitRunner ?? createReadOnlyGitRunner();
  const deadlineMs = options.deadlineMs ?? FILES_SEARCH_DEADLINE_MS;
  const nonRepoMaxFiles = options.nonRepoMaxFiles ?? FILES_SEARCH_NON_REPO_MAX_FILES;
  const nonRepoMaxDepth = options.nonRepoMaxDepth ?? FILES_SEARCH_NON_REPO_MAX_DEPTH;
  const chunkSize = Math.max(1, options.chunkSize ?? FILES_SEARCH_CHUNK_SIZE);
  const maxChunkHeaderBytes = Math.max(
    4_096,
    options.maxChunkHeaderBytes ?? DEFAULT_MAX_CHUNK_HEADER_BYTES,
  );
  const watcher = options.watcher;

  const cache = new Map<string, RootPathIndex>();
  const inFlight = new Map<string, InFlightBuild>();
  const generations = new Map<string, number>();

  function bumpGeneration(rootPath: string): number {
    const next = (generations.get(rootPath) ?? 0) + 1;
    generations.set(rootPath, next);
    return next;
  }

  function evictRoot(rootPath: string): void {
    bumpGeneration(rootPath);
    cache.delete(rootPath);
    const active = inFlight.get(rootPath);
    if (active) {
      inFlight.delete(rootPath);
      active.controller.abort();
    }
  }

  const detachEvent = watcher?.onEvent((notice) => {
    if (shouldInvalidateFromWatch(notice)) {
      evictRoot(notice.rootPath);
    }
  });
  const detachReleased = watcher?.onRootReleased?.((rootPath) => {
    evictRoot(rootPath);
  });

  function shouldRetainCache(rootPath: string): boolean {
    if (!watcher) return true;
    return watcher.listenerCount(rootPath) > 0;
  }

  async function obtainIndex(root: ManagedFilesRoot, signal: AbortSignal): Promise<RootPathIndex> {
    if (signal.aborted) {
      throw new FilesServiceError("cancelled", "Operation cancelled.");
    }
    const rootPath = root.resolved.rootPath;

    if (shouldRetainCache(rootPath)) {
      const cached = cache.get(rootPath);
      if (cached) return cached;
    } else {
      cache.delete(rootPath);
    }

    let flight = inFlight.get(rootPath);
    if (!flight) {
      const buildGen = generations.get(rootPath) ?? 0;
      const controller = new AbortController();
      const deadlineTimer = setTimeout(() => {
        controller.abort();
      }, deadlineMs);

      const promise = (
        root.resolved.kind === "git"
          ? buildGitPathIndex(git, rootPath, deadlineMs, controller.signal)
          : buildNonRepoPathIndex(rootPath, nonRepoMaxFiles, nonRepoMaxDepth, controller.signal)
      )
        .then((built) => {
          if ((generations.get(rootPath) ?? 0) === buildGen && shouldRetainCache(rootPath)) {
            cache.set(rootPath, built);
          }
          return built;
        })
        .finally(() => {
          clearTimeout(deadlineTimer);
          if (inFlight.get(rootPath)?.promise === promise) {
            inFlight.delete(rootPath);
          }
        });

      flight = { generation: buildGen, controller, promise, waiters: 0 };
      inFlight.set(rootPath, flight);
    }

    const activeFlight = flight;
    activeFlight.waiters += 1;

    return new Promise<RootPathIndex>((resolvePromise, rejectPromise) => {
      let settled = false;
      const cleanup = () => {
        signal.removeEventListener("abort", onAbort);
        activeFlight.waiters = Math.max(0, activeFlight.waiters - 1);
        if (activeFlight.waiters === 0 && inFlight.get(rootPath) === activeFlight) {
          inFlight.delete(rootPath);
          activeFlight.controller.abort();
        }
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        rejectPromise(new FilesServiceError("cancelled", "Operation cancelled."));
      };

      signal.addEventListener("abort", onAbort, { once: true });

      void activeFlight.promise.then(
        (built) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          activeFlight.waiters = Math.max(0, activeFlight.waiters - 1);
          resolvePromise(built);
        },
        (error: unknown) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          activeFlight.waiters = Math.max(0, activeFlight.waiters - 1);
          if (signal.aborted) {
            rejectPromise(new FilesServiceError("cancelled", "Operation cancelled."));
          } else if (error instanceof FilesServiceError) {
            rejectPromise(error);
          } else {
            rejectPromise(new FilesServiceError("internal_error", "Unexpected search error."));
          }
        },
      );
    });
  }

  return {
    async *search(root, query, searchOptions, signal): AsyncIterable<FilesSearchChunkData> {
      if (root.resolved.isRemoteMachine) {
        throw new FilesServiceError(
          "remote_machine_unsupported",
          "Not available on remote machines.",
        );
      }
      if (signal.aborted) {
        throw new FilesServiceError("cancelled", "Operation cancelled.");
      }

      const parsed = parseSearchQuery(query);
      if (!parsed) {
        yield {
          root: root.info.handle,
          seq: 0,
          entries: [],
          ancestors: [],
          done: true,
          totalMatches: 0,
          truncated: false,
        };
        return;
      }

      const limit = Math.min(
        FILES_SEARCH_MAX_RESULTS,
        Math.max(1, searchOptions.limit ?? FILES_SEARCH_MAX_RESULTS),
      );

      const index = await obtainIndex(root, signal);
      if (signal.aborted) {
        throw new FilesServiceError("cancelled", "Operation cancelled.");
      }

      const tier0: FilesSearchEntry[] = [];
      const tier1: FilesSearchEntry[] = [];
      const tier2: FilesSearchEntry[] = [];
      let totalMatches = 0;

      const indexedEntries = index.entries;
      for (let i = 0; i < indexedEntries.length; i += 1) {
        if ((i & (SCAN_ABORT_CHECK_STRIDE - 1)) === 0 && signal.aborted) {
          throw new FilesServiceError("cancelled", "Operation cancelled.");
        }
        const indexed = indexedEntries[i];
        if (!indexed) continue;
        const matched = matchIndexedPath(indexed, parsed);
        if (!matched) continue;
        totalMatches += 1;
        if (matched.tier === 0) {
          if (tier0.length < limit) tier0.push(matched.entry);
        } else if (matched.tier === 1) {
          if (tier1.length < limit) tier1.push(matched.entry);
        } else if (tier2.length < limit) {
          tier2.push(matched.entry);
        }
      }

      const selected: FilesSearchEntry[] = [];
      for (const bucket of [tier0, tier1, tier2]) {
        for (const item of bucket) {
          if (selected.length >= limit) break;
          selected.push(item);
        }
        if (selected.length >= limit) break;
      }
      const truncated = totalMatches > selected.length;

      if (selected.length === 0) {
        yield {
          root: root.info.handle,
          seq: 0,
          entries: [],
          ancestors: [],
          done: true,
          totalMatches: 0,
          truncated: false,
          ...(index.indexTruncated ? { indexTruncated: true } : {}),
        };
        return;
      }

      const seenAncestors = new Set<string>();
      let seq = 0;
      let cursor = 0;

      while (cursor < selected.length) {
        if (signal.aborted) {
          throw new FilesServiceError("cancelled", "Operation cancelled.");
        }

        const batchEntries: FilesSearchEntry[] = [];
        const batchPaths: string[] = [];
        let estimatedBytes = 256;

        while (cursor < selected.length && batchEntries.length < chunkSize) {
          const item = selected[cursor];
          if (!item) break;
          const nextBytes = estimateEntryBytes(item);
          if (batchEntries.length > 0 && estimatedBytes + nextBytes > maxChunkHeaderBytes) {
            break;
          }
          batchEntries.push(item);
          batchPaths.push(item.path);
          estimatedBytes += nextBytes;
          cursor += 1;
        }

        const ancestors = collectAncestorDirs(batchPaths, seenAncestors);
        const done = cursor >= selected.length;
        yield {
          root: root.info.handle,
          seq,
          entries: batchEntries,
          ancestors,
          done,
          totalMatches,
          truncated,
          ...(done && index.indexTruncated ? { indexTruncated: true } : {}),
        };
        seq += 1;
      }
    },

    invalidate(rootPath): void {
      evictRoot(rootPath);
    },

    indexedRootCount(): number {
      return cache.size;
    },

    hasCachedIndex(rootPath): boolean {
      return cache.has(rootPath);
    },

    clear(): void {
      for (const rootPath of Array.from(cache.keys())) {
        evictRoot(rootPath);
      }
      for (const rootPath of Array.from(inFlight.keys())) {
        evictRoot(rootPath);
      }
    },

    dispose(): void {
      detachEvent?.();
      detachReleased?.();
      for (const rootPath of Array.from(cache.keys())) {
        evictRoot(rootPath);
      }
      for (const rootPath of Array.from(inFlight.keys())) {
        evictRoot(rootPath);
      }
      generations.clear();
    },
  };
}
