import {
  FILES_DIR_LIST_MAX_CHAIN_DEPTH,
  parentRelativeDir,
  type FilesChangeEntry,
  type FilesChangesSummary,
  type FilesDirEntry,
} from "../contract.ts";

// React-free working-tree change indexing, summary formatting, deleted-entry merging, and
// changed-only hierarchy projection (ADR-0038, ADR-0039, Decision 0081, SIGO-422).

export interface FilesChangesIndex {
  readonly byPath: ReadonlyMap<string, FilesChangeEntry>;
  readonly changedDirs: ReadonlySet<string>;
}

export interface FormattedFilesChangesSummary {
  readonly text: string;
  readonly added: string;
  readonly removed: string;
}

export type ChangedOnlyTreeNode =
  | {
      readonly kind: "dir";
      readonly name: string;
      readonly path: string;
      readonly chain?: readonly string[] | undefined;
      readonly children: readonly ChangedOnlyTreeNode[];
    }
  | {
      readonly kind: "file";
      readonly name: string;
      readonly path: string;
      readonly change: FilesChangeEntry;
    };

export interface BuildChangedOnlyTreeOptions {
  readonly maxChainDepth?: number | undefined;
}

const EMPTY_CHANGES_INDEX: FilesChangesIndex = {
  byPath: new Map(),
  changedDirs: new Set(),
};

/** Return an empty immutable `FilesChangesIndex`. */
export function emptyChangesIndex(): FilesChangesIndex {
  return EMPTY_CHANGES_INDEX;
}

/** Index working-tree changes by path and collect every ancestor directory that contains changes. */
export function buildChangesIndex(entries: readonly FilesChangeEntry[]): FilesChangesIndex {
  if (entries.length === 0) return EMPTY_CHANGES_INDEX;
  const byPath = new Map<string, FilesChangeEntry>();
  const changedDirs = new Set<string>();

  for (const entry of entries) {
    byPath.set(entry.path, entry);
    let dir = parentRelativeDir(entry.path);
    while (dir.length > 0) {
      if (changedDirs.has(dir)) break;
      changedDirs.add(dir);
      dir = parentRelativeDir(dir);
    }
  }

  return { byPath, changedDirs };
}

/** Return true if `dirPath` (single folder or compacted chain path) contains any working-tree change. */
export function dirContainsChanges(index: FilesChangesIndex, dirPath: string): boolean {
  return dirPath.length > 0 && index.changedDirs.has(dirPath);
}

/** Compute total changed file count and aggregate `+added` / `-removed` line totals. */
export function summarizeFilesChanges(entries: readonly FilesChangeEntry[]): FilesChangesSummary {
  let added = 0;
  let removed = 0;
  for (const entry of entries) {
    if (entry.added !== null) added += entry.added;
    if (entry.removed !== null) removed += entry.removed;
  }
  return {
    fileCount: entries.length,
    added,
    removed,
  };
}

/** Format a `FilesChangesSummary` matching `DeskFiles` `files=changed` copy (uses Unicode minus U+2212). */
export function formatFilesChangesSummary(
  summary: FilesChangesSummary,
): FormattedFilesChangesSummary {
  return {
    text: `${summary.fileCount} ${summary.fileCount === 1 ? "file" : "files"} · relative to HEAD`,
    added: `+${summary.added}`,
    removed: `\u2212${summary.removed}`,
  };
}

interface MutableTrieDir {
  readonly name: string;
  readonly path: string;
  readonly dirs: Map<string, MutableTrieDir>;
  readonly files: Map<string, FilesChangeEntry>;
}

function compareNodeNames(
  leftKind: "dir" | "file",
  leftName: string,
  rightKind: "dir" | "file",
  rightName: string,
): number {
  const leftRank = leftKind === "dir" ? 0 : 1;
  const rightRank = rightKind === "dir" ? 0 : 1;
  if (leftRank !== rightRank) return leftRank - rightRank;
  const cmp = leftName.toLowerCase().localeCompare(rightName.toLowerCase(), "en");
  if (cmp !== 0) return cmp;
  return leftName < rightName ? -1 : leftName > rightName ? 1 : 0;
}

function compactTrieDir(dir: MutableTrieDir, maxChainDepth: number): ChangedOnlyTreeNode {
  const segments: string[] = [dir.name];
  let current = dir;

  while (segments.length < maxChainDepth && current.files.size === 0 && current.dirs.size === 1) {
    const onlyChild = current.dirs.values().next().value;
    if (!onlyChild) break;
    segments.push(onlyChild.name);
    current = onlyChild;
  }

  const children: ChangedOnlyTreeNode[] = [];
  for (const subDir of current.dirs.values()) {
    children.push(compactTrieDir(subDir, maxChainDepth));
  }
  for (const [fileName, change] of current.files) {
    children.push({
      kind: "file",
      name: fileName,
      path: change.path,
      change,
    });
  }
  children.sort((left, right) => compareNodeNames(left.kind, left.name, right.kind, right.name));

  return {
    kind: "dir",
    name: segments.join("/"),
    path: current.path,
    ...(segments.length > 1 ? { chain: segments } : {}),
    children,
  };
}

/**
 * Build a hierarchical changed-only tree directly from `entries` without listing any directories.
 * Merges single-child folder chains (up to `maxChainDepth`, defaulting to 10) matching `DeskFiles`.
 */
export function buildChangedOnlyTree(
  entries: readonly FilesChangeEntry[],
  options: BuildChangedOnlyTreeOptions = {},
): readonly ChangedOnlyTreeNode[] {
  if (entries.length === 0) return [];
  const maxChainDepth = Math.max(1, options.maxChainDepth ?? FILES_DIR_LIST_MAX_CHAIN_DEPTH);
  const root: MutableTrieDir = { name: "", path: "", dirs: new Map(), files: new Map() };

  for (const entry of entries) {
    const parts = entry.path.split("/");
    let cursor = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i];
      if (!seg) continue;
      const nextPath = cursor.path === "" ? seg : `${cursor.path}/${seg}`;
      let childDir = cursor.dirs.get(seg);
      if (!childDir) {
        childDir = { name: seg, path: nextPath, dirs: new Map(), files: new Map() };
        cursor.dirs.set(seg, childDir);
      }
      cursor = childDir;
    }
    const fileName = parts[parts.length - 1];
    if (fileName) {
      cursor.files.set(fileName, entry);
    }
  }

  const topLevel: ChangedOnlyTreeNode[] = [];
  for (const dir of root.dirs.values()) {
    topLevel.push(compactTrieDir(dir, maxChainDepth));
  }
  for (const [fileName, change] of root.files) {
    topLevel.push({
      kind: "file",
      name: fileName,
      path: change.path,
      change,
    });
  }
  topLevel.sort((left, right) => compareNodeNames(left.kind, left.name, right.kind, right.name));
  return topLevel;
}

/**
 * Merge deleted files from the working-tree change set into a listed directory's entries so
 * deleted tracked files remain visible in the full tree with their `D` status even after removal from disk.
 */
export function mergeDeletedEntriesIntoDir(
  dirPath: string,
  listed: readonly FilesDirEntry[],
  entries: readonly FilesChangeEntry[],
): readonly FilesDirEntry[] {
  if (entries.length === 0) return listed;

  const existingPaths = new Set(listed.map((item) => item.path));
  const synthetic: FilesDirEntry[] = [];

  for (const change of entries) {
    if (change.status !== "deleted") continue;
    if (parentRelativeDir(change.path) !== dirPath) continue;
    if (existingPaths.has(change.path)) continue;
    const slash = change.path.lastIndexOf("/");
    const name = slash >= 0 ? change.path.slice(slash + 1) : change.path;
    synthetic.push({ name, path: change.path, kind: "file" });
    existingPaths.add(change.path);
  }

  if (synthetic.length === 0) return listed;

  return [...listed, ...synthetic].sort((left, right) =>
    compareNodeNames(
      left.kind === "dir" ? "dir" : "file",
      left.name,
      right.kind === "dir" ? "dir" : "file",
      right.name,
    ),
  );
}
