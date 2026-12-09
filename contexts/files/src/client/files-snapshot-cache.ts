import { z } from "zod";

import {
  FILES_DIR_LIST_MAX_CHAIN_DEPTH,
  filesChangesSnapshotSchema,
  filesRootInfoSchema,
  relativePathSchema,
  type FilesChangesSnapshot,
  type FilesDirEntry,
  type FilesEntryKind,
  type FilesRootInfo,
} from "../contract.ts";

// React-free offline Files tree snapshot store port and helpers (ADR-0039, ADR-0012, SIGO-426):
// persists ONLY loaded directory entries (names, paths, kinds, chains, ignored flags),
// Git change marks/summary, expansion state, root metadata, and timestamps.
// NEVER persists file contents. Enforces 20-root LRU retention and at most 20,000 rows per root.

export const FILES_SNAPSHOT_VERSION = 1 as const;
export const FILES_SNAPSHOT_MAX_ROOTS: number = 20;
export const FILES_SNAPSHOT_MAX_ROWS_PER_ROOT: number = 20_000;

export interface FilesSnapshotEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: FilesEntryKind;
  readonly chain?: readonly string[] | undefined;
  readonly ignored?: boolean | undefined;
}

export interface FilesSnapshotDir {
  readonly path: string;
  readonly entries: readonly FilesSnapshotEntry[];
  readonly truncated: boolean;
}

export interface FilesRootSnapshot {
  readonly version: 1;
  readonly rootKey: string;
  readonly environmentId: string;
  readonly terminalKey?: string | undefined;
  readonly root: FilesRootInfo;
  readonly computerName?: string | undefined;
  readonly isRemoteComputer: boolean;
  readonly directories: readonly FilesSnapshotDir[];
  readonly expandedPaths: readonly string[];
  readonly changes: FilesChangesSnapshot | null;
  readonly savedAt: number;
  readonly accessedAt: number;
}

export interface BuildFilesRootSnapshotInput {
  readonly rootKey: string;
  readonly environmentId: string;
  readonly terminalKey?: string | undefined;
  readonly root: FilesRootInfo;
  readonly computerName?: string | undefined;
  readonly isRemoteComputer: boolean;
  readonly directories: readonly {
    readonly path: string;
    readonly entries: readonly FilesDirEntry[];
    readonly truncated: boolean;
  }[];
  readonly expandedPaths: readonly string[];
  readonly changes: FilesChangesSnapshot | null;
  readonly savedAt: number;
  readonly accessedAt?: number | undefined;
  readonly maxRows?: number | undefined;
}

export interface FilesSnapshotCache {
  save(snapshot: FilesRootSnapshot): Promise<void>;
  load(rootKey: string): Promise<FilesRootSnapshot | null>;
  loadLatestForEnvironment(
    environmentId: string,
    terminalKey?: string,
  ): Promise<FilesRootSnapshot | null>;
  list(): Promise<readonly FilesRootSnapshot[]>;
  delete(rootKey: string): Promise<void>;
  clearEnvironment(environmentId: string): Promise<void>;
  clearAll(): Promise<void>;
}

const nonNegativeIntSchema: z.ZodType<number> = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);

/** Strict schema for a persisted directory entry: excludes file sizes and forbids any content fields. */
export const filesSnapshotEntrySchema: z.ZodType<FilesSnapshotEntry> = z.strictObject({
  name: z.string().min(1).max(4096),
  path: relativePathSchema,
  kind: z.enum(["dir", "file", "symlink"]),
  chain: z.array(z.string().min(1).max(512)).min(2).max(FILES_DIR_LIST_MAX_CHAIN_DEPTH).optional(),
  ignored: z.boolean().optional(),
});

export const filesSnapshotDirSchema: z.ZodType<FilesSnapshotDir> = z.strictObject({
  path: relativePathSchema,
  entries: z.array(filesSnapshotEntrySchema).max(FILES_SNAPSHOT_MAX_ROWS_PER_ROOT),
  truncated: z.boolean(),
});

export const filesRootSnapshotSchema: z.ZodType<FilesRootSnapshot> = z.strictObject({
  version: z.literal(FILES_SNAPSHOT_VERSION),
  rootKey: z.string().min(1).max(2_048),
  environmentId: z.string().min(1).max(1_536),
  terminalKey: z.string().min(1).max(512).optional(),
  root: filesRootInfoSchema,
  computerName: z.string().min(1).max(256).optional(),
  isRemoteComputer: z.boolean(),
  directories: z.array(filesSnapshotDirSchema),
  expandedPaths: z.array(relativePathSchema),
  changes: filesChangesSnapshotSchema.nullable(),
  savedAt: nonNegativeIntSchema,
  accessedAt: nonNegativeIntSchema,
});

function pathDepth(dirPath: string): number {
  if (dirPath === "") return 0;
  let depth = 1;
  for (let i = 0; i < dirPath.length; i += 1) {
    if (dirPath.charCodeAt(i) === 47) depth += 1;
  }
  return depth;
}

function compareDirPathsBfs(a: string, b: string): number {
  const depthDiff = pathDepth(a) - pathDepth(b);
  if (depthDiff !== 0) return depthDiff;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sanitizeEntry(entry: FilesDirEntry): FilesSnapshotEntry {
  return {
    name: entry.name,
    path: entry.path,
    kind: entry.kind,
    ...(entry.chain && entry.chain.length >= 2 ? { chain: [...entry.chain] } : {}),
    ...(entry.ignored ? { ignored: true } : {}),
  };
}

function sanitizeChanges(
  changes: FilesChangesSnapshot | null,
  maxRows: number,
): FilesChangesSnapshot | null {
  if (!changes) return null;
  const limit = Math.min(changes.entries.length, maxRows);
  const entries: FilesChangesSnapshot["entries"][number][] = [];
  for (let i = 0; i < limit; i += 1) {
    const entry = changes.entries[i];
    if (!entry) continue;
    const clean: {
      path: string;
      status: FilesChangesSnapshot["entries"][number]["status"];
      untracked?: boolean;
      added: number | null;
      removed: number | null;
      binary?: boolean;
    } = {
      path: entry.path,
      status: entry.status,
      added: entry.added,
      removed: entry.removed,
    };
    if (entry.untracked) clean.untracked = true;
    if (entry.binary) clean.binary = true;
    entries.push(clean);
  }
  const truncated = Boolean(changes.truncated) || entries.length < changes.entries.length;
  return {
    root: changes.root,
    isGitRepo: changes.isGitRepo,
    entries,
    summary: {
      fileCount: changes.summary.fileCount,
      added: changes.summary.added,
      removed: changes.summary.removed,
    },
    ...(truncated ? { truncated: true } : {}),
    unavailable: changes.unavailable,
    ...(changes.unavailableReason ? { unavailableReason: changes.unavailableReason } : {}),
  };
}

/**
 * Construct a strictly validated, content-free `FilesRootSnapshot` enforcing the per-root row cap
 * (default 20,000 rows) in deterministic breadth-first directory order.
 */
export function buildFilesRootSnapshot(input: BuildFilesRootSnapshotInput): FilesRootSnapshot {
  const maxRows = Math.max(
    1,
    Math.min(
      FILES_SNAPSHOT_MAX_ROWS_PER_ROOT,
      Math.floor(input.maxRows ?? FILES_SNAPSHOT_MAX_ROWS_PER_ROOT),
    ),
  );
  const sortedDirs = [...input.directories].sort((a, b) => compareDirPathsBfs(a.path, b.path));
  const directories: FilesSnapshotDir[] = [];
  let remaining = maxRows;

  for (const dir of sortedDirs) {
    if (remaining <= 0 && dir.entries.length > 0) break;
    if (dir.entries.length <= remaining) {
      directories.push({
        path: dir.path,
        entries: dir.entries.map(sanitizeEntry),
        truncated: dir.truncated,
      });
      remaining -= dir.entries.length;
    } else {
      directories.push({
        path: dir.path,
        entries: dir.entries.slice(0, remaining).map(sanitizeEntry),
        truncated: true,
      });
      remaining = 0;
    }
  }

  const expandedPaths = Array.from(new Set(input.expandedPaths)).sort();
  const savedAt = Math.max(0, Math.floor(input.savedAt));
  const accessedAt = Math.max(0, Math.floor(input.accessedAt ?? savedAt));

  const candidate: FilesRootSnapshot = {
    version: FILES_SNAPSHOT_VERSION,
    rootKey: input.rootKey,
    environmentId: input.environmentId,
    ...(input.terminalKey ? { terminalKey: input.terminalKey } : {}),
    root: {
      handle: input.root.handle,
      name: input.root.name,
      kind: input.root.kind,
      branch: input.root.branch,
      isRemoteMachine: input.root.isRemoteMachine,
      revision: input.root.revision,
    },
    ...(input.computerName ? { computerName: input.computerName } : {}),
    isRemoteComputer: input.isRemoteComputer,
    directories,
    expandedPaths,
    changes: sanitizeChanges(input.changes, maxRows),
    savedAt,
    accessedAt,
  };

  return filesRootSnapshotSchema.parse(candidate);
}

/** Count total persisted directory entry rows across all loaded directories in a snapshot. */
export function countFilesRootSnapshotRows(
  snapshot: Pick<FilesRootSnapshot, "directories">,
): number {
  let total = 0;
  for (const dir of snapshot.directories) {
    total += dir.entries.length;
  }
  return total;
}

function compareSnapshotsRecency(a: FilesRootSnapshot, b: FilesRootSnapshot): number {
  if (a.accessedAt !== b.accessedAt) return b.accessedAt - a.accessedAt;
  if (a.savedAt !== b.savedAt) return b.savedAt - a.savedAt;
  if (a.rootKey < b.rootKey) return -1;
  if (a.rootKey > b.rootKey) return 1;
  return 0;
}

function compareSnapshotsSavedAt(a: FilesRootSnapshot, b: FilesRootSnapshot): number {
  if (a.savedAt !== b.savedAt) return b.savedAt - a.savedAt;
  if (a.accessedAt !== b.accessedAt) return b.accessedAt - a.accessedAt;
  if (a.rootKey < b.rootKey) return -1;
  if (a.rootKey > b.rootKey) return 1;
  return 0;
}

export interface PruneFilesSnapshotsResult {
  readonly kept: readonly FilesRootSnapshot[];
  readonly evictedKeys: readonly string[];
}

/**
 * Enforce LRU retention of the `maxRoots` (default 20) most recently accessed root snapshots.
 * Shared across IndexedDB, mobile local store, and in-memory implementations.
 */
export function pruneFilesSnapshotsLru(
  snapshots: readonly FilesRootSnapshot[],
  maxRoots: number = FILES_SNAPSHOT_MAX_ROOTS,
): PruneFilesSnapshotsResult {
  const limit = Math.max(0, Math.floor(maxRoots));
  const sorted = [...snapshots].sort(compareSnapshotsRecency);
  const kept = sorted.slice(0, limit);
  const evictedKeys = sorted.slice(limit).map((snapshot) => snapshot.rootKey);
  return { kept, evictedKeys };
}

/** Validate untrusted persisted data from IndexedDB or local storage; returns `null` if invalid or containing forbidden fields. */
export function parseFilesRootSnapshot(raw: unknown): FilesRootSnapshot | null {
  const parsed = filesRootSnapshotSchema.safeParse(raw);
  if (!parsed.success) return null;
  if (countFilesRootSnapshotRows(parsed.data) > FILES_SNAPSHOT_MAX_ROWS_PER_ROOT) return null;
  return parsed.data;
}

/** Format relative age matching DeskFiles `files=offline` copy (`"just now"`, `"4 min ago"`, `"2 hr ago"`, `"3 d ago"`). */
export function formatFilesSnapshotAge(savedAtMs: number, nowMs: number = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - savedAtMs) / 1_000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} hr ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay} d ago`;
}

/** Format the DeskFiles `files=offline` status notice detail line. */
export function formatFilesOfflineNoticeDetail(
  savedAtMs: number | null,
  nowMs: number = Date.now(),
): string {
  if (savedAtMs === null) {
    return "No saved file list for this computer yet. Files open again when the computer is back.";
  }
  return `Showing files from ${formatFilesSnapshotAge(savedAtMs, nowMs)}. Files open again when the computer is back.`;
}

export interface MemoryFilesSnapshotCacheOptions {
  readonly maxRoots?: number | undefined;
  readonly maxRowsPerRoot?: number | undefined;
  readonly now?: (() => number) | undefined;
}

/** In-memory `FilesSnapshotCache` implementation (used for tests and fallback when IndexedDB is unavailable). */
export function createMemoryFilesSnapshotCache(
  options: MemoryFilesSnapshotCacheOptions = {},
): FilesSnapshotCache {
  const maxRoots = options.maxRoots ?? FILES_SNAPSHOT_MAX_ROOTS;
  const maxRows = options.maxRowsPerRoot ?? FILES_SNAPSHOT_MAX_ROWS_PER_ROOT;
  const now = options.now ?? (() => Date.now());
  const records = new Map<string, FilesRootSnapshot>();

  return {
    async save(snapshot): Promise<void> {
      const sanitized = buildFilesRootSnapshot({
        rootKey: snapshot.rootKey,
        environmentId: snapshot.environmentId,
        terminalKey: snapshot.terminalKey,
        root: snapshot.root,
        computerName: snapshot.computerName,
        isRemoteComputer: snapshot.isRemoteComputer,
        directories: snapshot.directories,
        expandedPaths: snapshot.expandedPaths,
        changes: snapshot.changes,
        savedAt: snapshot.savedAt,
        accessedAt: now(),
        maxRows,
      });
      records.set(sanitized.rootKey, sanitized);
      const { evictedKeys } = pruneFilesSnapshotsLru(Array.from(records.values()), maxRoots);
      for (const key of evictedKeys) {
        records.delete(key);
      }
    },

    async load(rootKey): Promise<FilesRootSnapshot | null> {
      const existing = records.get(rootKey);
      if (!existing) return null;
      const touched: FilesRootSnapshot = { ...existing, accessedAt: now() };
      records.set(rootKey, touched);
      return touched;
    },

    async loadLatestForEnvironment(environmentId, terminalKey): Promise<FilesRootSnapshot | null> {
      const matches = Array.from(records.values()).filter(
        (record) => record.environmentId === environmentId,
      );
      if (matches.length === 0) return null;
      const preferred = terminalKey
        ? matches.filter((record) => record.terminalKey === terminalKey)
        : [];
      const pool = preferred.length > 0 ? preferred : matches;
      pool.sort(compareSnapshotsSavedAt);
      const chosen = pool[0];
      if (!chosen) return null;
      const touched: FilesRootSnapshot = { ...chosen, accessedAt: now() };
      records.set(chosen.rootKey, touched);
      return touched;
    },

    async list(): Promise<readonly FilesRootSnapshot[]> {
      return Array.from(records.values()).sort(compareSnapshotsRecency);
    },

    async delete(rootKey): Promise<void> {
      records.delete(rootKey);
    },

    async clearEnvironment(environmentId): Promise<void> {
      for (const [key, record] of records) {
        if (record.environmentId === environmentId) {
          records.delete(key);
        }
      }
    },

    async clearAll(): Promise<void> {
      records.clear();
    },
  };
}
