import {
  FILES_DIR_LIST_MAX_CHAIN_DEPTH,
  FILES_SEARCH_MAX_RESULTS,
  type FilesEntryKind,
  type FilesSearchEntry,
  type FilesSearchMatchSpan,
} from "../contract.ts";

// React-free filter tree projection, highlight-span slicing, and match count formatting
// (ADR-0038, ADR-0039, Decision 0081, SIGO-425).

export interface FilesHighlightSegment {
  readonly text: string;
  readonly hit: boolean;
  readonly offset: number;
}

export type FilteredTreeNode =
  | {
      readonly kind: "dir";
      readonly name: string;
      readonly path: string;
      readonly chain?: readonly string[] | undefined;
      readonly matchSpans?: readonly FilesSearchMatchSpan[] | undefined;
      readonly children: readonly FilteredTreeNode[];
    }
  | {
      readonly kind: "file";
      readonly name: string;
      readonly path: string;
      readonly entryKind: FilesEntryKind;
      readonly matchSpans?: readonly FilesSearchMatchSpan[] | undefined;
    };

export interface BuildFilteredTreeOptions {
  readonly maxChainDepth?: number | undefined;
}

interface MutableFilteredDir {
  readonly name: string;
  readonly path: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly spans: FilesSearchMatchSpan[];
  readonly dirs: Map<string, MutableFilteredDir>;
  readonly files: Map<string, { readonly entry: FilesSearchEntry; readonly name: string }>;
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

function mergeLocalSpans(
  spans: FilesSearchMatchSpan[],
): readonly FilesSearchMatchSpan[] | undefined {
  if (spans.length === 0) return undefined;
  if (spans.length === 1) return spans;
  spans.sort((left, right) => (left[0] !== right[0] ? left[0] - right[0] : left[1] - right[1]));
  const merged: FilesSearchMatchSpan[] = [];
  for (const span of spans) {
    const prev = merged[merged.length - 1];
    if (!prev || span[0] > prev[1]) {
      merged.push(span);
    } else if (span[1] > prev[1]) {
      merged[merged.length - 1] = [prev[0], span[1]];
    }
  }
  return merged;
}

function projectSpansIntoRange(
  spans: readonly FilesSearchMatchSpan[] | undefined,
  rangeStart: number,
  rangeEnd: number,
  targetOffset = 0,
): FilesSearchMatchSpan[] {
  if (!spans || spans.length === 0) return [];
  const out: FilesSearchMatchSpan[] = [];
  for (const [start, end] of spans) {
    const clampedStart = Math.max(start, rangeStart);
    const clampedEnd = Math.min(end, rangeEnd);
    if (clampedStart < clampedEnd) {
      out.push([clampedStart - rangeStart + targetOffset, clampedEnd - rangeStart + targetOffset]);
    }
  }
  return out;
}

function compactFilteredDir(dir: MutableFilteredDir, maxChainDepth: number): FilteredTreeNode {
  const chainDirs: MutableFilteredDir[] = [dir];
  let current = dir;

  while (chainDirs.length < maxChainDepth && current.files.size === 0 && current.dirs.size === 1) {
    const onlyChild = current.dirs.values().next().value;
    if (!onlyChild) break;
    chainDirs.push(onlyChild);
    current = onlyChild;
  }

  const segments = chainDirs.map((item) => item.name);
  const combinedSpans: FilesSearchMatchSpan[] = [];
  let labelOffset = 0;
  for (let i = 0; i < chainDirs.length; i += 1) {
    const item = chainDirs[i];
    if (!item) continue;
    for (const [start, end] of item.spans) {
      combinedSpans.push([start + labelOffset, end + labelOffset]);
    }
    labelOffset += item.name.length + 1;
  }

  const children: FilteredTreeNode[] = [];
  for (const subDir of current.dirs.values()) {
    children.push(compactFilteredDir(subDir, maxChainDepth));
  }
  for (const { entry, name } of current.files.values()) {
    const baseStart = entry.path.length - name.length;
    const fileSpans = mergeLocalSpans(
      projectSpansIntoRange(entry.matches, baseStart, entry.path.length),
    );
    children.push({
      kind: "file",
      name,
      path: entry.path,
      entryKind: entry.kind,
      ...(fileSpans ? { matchSpans: fileSpans } : {}),
    });
  }
  children.sort((left, right) => compareNodeNames(left.kind, left.name, right.kind, right.name));

  const dirSpans = mergeLocalSpans(combinedSpans);
  return {
    kind: "dir",
    name: segments.join("/"),
    path: current.path,
    ...(segments.length > 1 ? { chain: segments } : {}),
    ...(dirSpans ? { matchSpans: dirSpans } : {}),
    children,
  };
}

/**
 * Build a hierarchical filtered tree from server `search` entries, keeping directory ancestry,
 * merging single-child folder chains (up to 10 levels), and projecting match highlight spans onto
 * both file names and compacted directory labels.
 */
export function buildFilteredTree(
  entries: readonly FilesSearchEntry[],
  options: BuildFilteredTreeOptions = {},
): readonly FilteredTreeNode[] {
  if (entries.length === 0) return [];
  const maxChainDepth = Math.max(1, options.maxChainDepth ?? FILES_DIR_LIST_MAX_CHAIN_DEPTH);
  const root: MutableFilteredDir = {
    name: "",
    path: "",
    startOffset: 0,
    endOffset: 0,
    spans: [],
    dirs: new Map(),
    files: new Map(),
  };

  for (const entry of entries) {
    const parts = entry.path.split("/");
    let cursor = root;
    let offset = 0;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i];
      if (!seg) continue;
      const segStart = offset;
      const segEnd = offset + seg.length;
      const nextPath = cursor.path === "" ? seg : `${cursor.path}/${seg}`;
      let childDir = cursor.dirs.get(seg);
      if (!childDir) {
        childDir = {
          name: seg,
          path: nextPath,
          startOffset: segStart,
          endOffset: segEnd,
          spans: [],
          dirs: new Map(),
          files: new Map(),
        };
        cursor.dirs.set(seg, childDir);
      }
      if (entry.matches) {
        const local = projectSpansIntoRange(entry.matches, segStart, segEnd);
        for (const span of local) childDir.spans.push(span);
      }
      cursor = childDir;
      offset = segEnd + 1;
    }
    const fileName = parts[parts.length - 1];
    if (fileName) {
      cursor.files.set(fileName, { entry, name: fileName });
    }
  }

  const topLevel: FilteredTreeNode[] = [];
  for (const dir of root.dirs.values()) {
    topLevel.push(compactFilteredDir(dir, maxChainDepth));
  }
  for (const { entry, name } of root.files.values()) {
    const baseStart = entry.path.length - name.length;
    const fileSpans = mergeLocalSpans(
      projectSpansIntoRange(entry.matches, baseStart, entry.path.length),
    );
    topLevel.push({
      kind: "file",
      name,
      path: entry.path,
      entryKind: entry.kind,
      ...(fileSpans ? { matchSpans: fileSpans } : {}),
    });
  }
  topLevel.sort((left, right) => compareNodeNames(left.kind, left.name, right.kind, right.name));
  return topLevel;
}

/** Split `text` into non-overlapping plain and highlighted segments from sorted `spans`. */
export function splitHighlightSegments(
  text: string,
  spans: readonly FilesSearchMatchSpan[] | undefined,
): readonly FilesHighlightSegment[] {
  if (!spans || spans.length === 0 || text.length === 0) {
    return [{ text, hit: false, offset: 0 }];
  }
  const segments: FilesHighlightSegment[] = [];
  let cursor = 0;
  for (const [rawStart, rawEnd] of spans) {
    const start = Math.max(cursor, Math.min(rawStart, text.length));
    const end = Math.max(start, Math.min(rawEnd, text.length));
    if (start > cursor) {
      segments.push({ text: text.slice(cursor, start), hit: false, offset: cursor });
    }
    if (end > start) {
      segments.push({ text: text.slice(start, end), hit: true, offset: start });
      cursor = end;
    }
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), hit: false, offset: cursor });
  }
  return segments.length > 0 ? segments : [{ text, hit: false, offset: 0 }];
}

/** Format the filter match count displayed inside the Files rail filter pill (`DeskFiles` `files=filter`). */
export function formatFilesFilterCount(
  totalMatches: number,
  truncated: boolean,
  cap: number = FILES_SEARCH_MAX_RESULTS,
): string {
  if (truncated) {
    return `${cap.toLocaleString("en-US")}+`;
  }
  return `${totalMatches.toLocaleString("en-US")} ${totalMatches === 1 ? "file" : "files"}`;
}
