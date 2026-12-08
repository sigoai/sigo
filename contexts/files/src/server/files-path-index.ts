import { opendir, realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";

import { createReadOnlyGitRunner, type ReadOnlyGitRunner } from "@sigo/environment/server";

import {
  collectAncestorDirs,
  FILES_SEARCH_CHUNK_SIZE,
  FILES_SEARCH_DEADLINE_MS,
  FILES_SEARCH_MAX_RESULTS,
  FILES_SEARCH_MAX_SPANS_PER_ENTRY,
  FILES_SEARCH_NON_REPO_MAX_DEPTH,
  FILES_SEARCH_NON_REPO_MAX_FILES,
  validateRelativePath,
  type FilesSearchEntry,
  type FilesSearchEntryKind,
  type FilesSearchMatchSpan,
} from "../contract.ts";
import type { ManagedFilesRoot } from "./files-reader.ts";
import type { FilesWatcher, FilesWatchNotification } from "./local-worktree-watcher.ts";
import { FilesServiceError } from "./worktree-source.ts";

// Per-root in-memory path index and streaming search service (ADR-0038, SIGO-425):
// - Git repos: indexed via hardened `git --no-optional-locks ls-files -z --cached --others --exclude-standard`.
// - Non-repo roots: bounded filesystem walk with depth + file limits, skipping `.git` and symlinked dirs.
// - Automatically invalidated via `FilesWatcher.onEvent` on create/delete/gitMetaChanged/overflow/`.gitignore`.
// - Evicted immediately via `FilesWatcher.onRootReleased` when a root is no longer watched.
// - Streams matched paths + sorted newly-introduced ancestor directories up to 2,000 hits with exact total count.

/** 64 MiB stdout buffer so `git ls-files -z` scales smoothly past 100,000+ tracked paths. */
const GIT_LS_FILES_MAX_BUFFER_BYTES = 64 * 1024 * 1024;
/** Target JSON header byte budget per streamed chunk (comfortably below 64 KiB `MAX_FILES_HEADER_BYTES`). */
const DEFAULT_MAX_CHUNK_HEADER_BYTES = 40 * 1024;
/** Check AbortSignal every N scanned entries for fast cancellation without loop overhead. */
const SCAN_ABORT_CHECK_STRIDE = 4_096;

export interface IndexedPathEntry {
  readonly path: string;
  readonly lowerPath: string;
  readonly baseStart: number;
  readonly kind: FilesSearchEntryKind;
}

interface RootPathIndex {
  readonly entries: readonly IndexedPathEntry[];
  readonly indexTruncated: boolean;
}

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

interface ParsedQuery {
  readonly rawLower: string;
  readonly tokens: readonly string[];
}

interface MatchedCandidate {
  readonly tier: 0 | 1 | 2;
  readonly entry: FilesSearchEntry;
}

function parseSearchQuery(query: string): ParsedQuery | null {
  const trimmed = query.trim();
  if (trimmed.length === 0) return null;
  const rawLower = trimmed.toLowerCase();
  const tokens = rawLower.split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length === 0) return null;
  return { rawLower, tokens };
}

function mergeSpans(rawSpans: FilesSearchMatchSpan[]): readonly FilesSearchMatchSpan[] {
  if (rawSpans.length <= 1) return rawSpans;
  rawSpans.sort((left, right) => (left[0] !== right[0] ? left[0] - right[0] : left[1] - right[1]));
  const merged: FilesSearchMatchSpan[] = [];
  for (const span of rawSpans) {
    const prev = merged[merged.length - 1];
    if (!prev || span[0] > prev[1]) {
      merged.push(span);
    } else if (span[1] > prev[1]) {
      merged[merged.length - 1] = [prev[0], span[1]];
    }
  }
  return merged.length > FILES_SEARCH_MAX_SPANS_PER_ENTRY
    ? merged.slice(0, FILES_SEARCH_MAX_SPANS_PER_ENTRY)
    : merged;
}

function collectTokenSpans(lowerPath: string, token: string, out: FilesSearchMatchSpan[]): number {
  let first = -1;
  let from = 0;
  while (out.length < FILES_SEARCH_MAX_SPANS_PER_ENTRY) {
    const idx = lowerPath.indexOf(token, from);
    if (idx < 0) break;
    if (first < 0) first = idx;
    out.push([idx, idx + token.length]);
    from = idx + token.length;
  }
  return first;
}

/**
 * Match a single indexed path against a parsed query.
 * Prefers exact substring matches (including spaces); falls back to multi-token substring matching.
 */
export function matchIndexedPath(
  entry: IndexedPathEntry,
  query: ParsedQuery,
): MatchedCandidate | null {
  const { lowerPath, baseStart } = entry;
  const exactIndex = lowerPath.indexOf(query.rawLower);
  if (exactIndex >= 0) {
    const spans: FilesSearchMatchSpan[] = [];
    collectTokenSpans(lowerPath, query.rawLower, spans);
    const baseMatchIndex = lowerPath.indexOf(query.rawLower, baseStart);
    const tier: 0 | 1 | 2 = baseMatchIndex === baseStart ? 0 : baseMatchIndex > baseStart ? 1 : 2;
    return {
      tier,
      entry: {
        path: entry.path,
        kind: entry.kind,
        matches: mergeSpans(spans),
      },
    };
  }

  if (query.tokens.length <= 1) {
    return null;
  }

  const spans: FilesSearchMatchSpan[] = [];
  let allInBase = true;
  for (const token of query.tokens) {
    const first = collectTokenSpans(lowerPath, token, spans);
    if (first < 0) return null;
    if (lowerPath.indexOf(token, baseStart) < 0) {
      allInBase = false;
    }
  }

  return {
    tier: allInBase ? 1 : 2,
    entry: {
      path: entry.path,
      kind: entry.kind,
      matches: mergeSpans(spans),
    },
  };
}

function isInsideRoot(rootRealPath: string, candidatePath: string): boolean {
  if (candidatePath === rootRealPath) return true;
  const prefix = rootRealPath.endsWith(sep) ? rootRealPath : `${rootRealPath}${sep}`;
  return candidatePath.startsWith(prefix);
}

function toIndexedEntry(relPath: string, kind: FilesSearchEntryKind): IndexedPathEntry {
  const slash = relPath.lastIndexOf("/");
  return {
    path: relPath,
    lowerPath: relPath.toLowerCase(),
    baseStart: slash >= 0 ? slash + 1 : 0,
    kind,
  };
}

function shouldInvalidateFromWatch(notice: FilesWatchNotification): boolean {
  if (notice.gitMetaChanged || notice.overflow) return true;
  for (const file of notice.files) {
    if (file.kind === "create" || file.kind === "delete") return true;
    if (file.path === ".gitignore" || file.path.endsWith("/.gitignore")) return true;
  }
  return false;
}

async function buildGitPathIndex(
  git: ReadOnlyGitRunner,
  rootPath: string,
  deadlineMs: number,
  signal: AbortSignal,
): Promise<RootPathIndex> {
  if (signal.aborted) {
    throw new FilesServiceError("cancelled", "Operation cancelled.");
  }
  const result = await git.run(
    ["--no-optional-locks", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    rootPath,
    {
      signal,
      timeoutMs: deadlineMs,
      maxBuffer: GIT_LS_FILES_MAX_BUFFER_BYTES,
    },
  );
  if (!result.ok) {
    if (result.reason === "aborted") {
      throw new FilesServiceError("cancelled", "Operation cancelled.");
    }
    if (result.reason === "timeout") {
      throw new FilesServiceError("timeout", "Search index timed out.");
    }
    throw new FilesServiceError("unavailable", "Could not index repository files.");
  }

  const seen = new Set<string>();
  const entries: IndexedPathEntry[] = [];
  const raw = result.stdout;
  let start = 0;
  let count = 0;

  while (start < raw.length) {
    if ((count & (SCAN_ABORT_CHECK_STRIDE - 1)) === 0 && signal.aborted) {
      throw new FilesServiceError("cancelled", "Operation cancelled.");
    }
    count += 1;
    const nul = raw.indexOf("\0", start);
    const end = nul >= 0 ? nul : raw.length;
    const item = raw.slice(start, end);
    start = nul >= 0 ? nul + 1 : raw.length;
    if (item.length === 0) continue;
    const checked = validateRelativePath(item);
    if (!checked.ok || checked.path.length === 0 || seen.has(checked.path)) continue;
    seen.add(checked.path);
    entries.push(toIndexedEntry(checked.path, "file"));
  }

  return { entries, indexTruncated: false };
}

async function buildNonRepoPathIndex(
  rootPath: string,
  maxFiles: number,
  maxDepth: number,
  signal: AbortSignal,
): Promise<RootPathIndex> {
  if (signal.aborted) {
    throw new FilesServiceError("cancelled", "Operation cancelled.");
  }

  let rootReal: string;
  try {
    rootReal = await realpath(rootPath);
  } catch {
    throw new FilesServiceError("unavailable", "Could not inspect Files root.");
  }

  const entries: IndexedPathEntry[] = [];
  let indexTruncated = false;

  interface QueueItem {
    readonly absDir: string;
    readonly relDir: string;
    readonly depth: number;
  }

  const queue: QueueItem[] = [{ absDir: rootReal, relDir: "", depth: 0 }];
  let cursor = 0;

  while (cursor < queue.length) {
    if (signal.aborted) {
      throw new FilesServiceError("cancelled", "Operation cancelled.");
    }
    const current = queue[cursor];
    cursor += 1;
    if (!current) break;

    let dir: Awaited<ReturnType<typeof opendir>>;
    try {
      dir = await opendir(current.absDir);
    } catch {
      continue;
    }

    const childDirs: QueueItem[] = [];
    const childFiles: IndexedPathEntry[] = [];

    try {
      for await (const dirent of dir) {
        if (signal.aborted) {
          throw new FilesServiceError("cancelled", "Operation cancelled.");
        }
        if (dirent.name === ".git") continue;
        const relPath = current.relDir === "" ? dirent.name : `${current.relDir}/${dirent.name}`;
        const checked = validateRelativePath(relPath);
        if (!checked.ok || checked.path.length === 0) continue;

        if (dirent.isSymbolicLink()) {
          // List symlinks without recursing into symlinked directories (prevents escape & cycles).
          childFiles.push(toIndexedEntry(checked.path, "symlink"));
        } else if (dirent.isDirectory()) {
          if (current.depth + 1 < maxDepth) {
            const absChild = resolve(current.absDir, dirent.name);
            if (isInsideRoot(rootReal, absChild)) {
              childDirs.push({
                absDir: absChild,
                relDir: checked.path,
                depth: current.depth + 1,
              });
            }
          }
        } else {
          childFiles.push(toIndexedEntry(checked.path, "file"));
        }
      }
    } finally {
      await dir.close().catch(() => undefined);
    }

    childFiles.sort((left, right) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
    );
    for (const fileEntry of childFiles) {
      if (entries.length >= maxFiles) {
        indexTruncated = true;
        break;
      }
      entries.push(fileEntry);
    }
    if (indexTruncated) break;

    childDirs.sort((left, right) =>
      left.relDir < right.relDir ? -1 : left.relDir > right.relDir ? 1 : 0,
    );
    for (const sub of childDirs) {
      queue.push(sub);
    }
  }

  return { entries, indexTruncated };
}

function estimateEntryBytes(entry: FilesSearchEntry): number {
  const spansBytes = entry.matches ? entry.matches.length * 14 : 0;
  return entry.path.length * 2 + 48 + spansBytes;
}

/** Create a per-root in-memory path index and streaming search service (ADR-0038, SIGO-425). */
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
