import { validateRelativePath, type FilesEntryKind } from "../contract.ts";

// Remote directory listing tree parsing and single-child compaction (ADR-0038, SIGO-427).

export interface RawDirEntry {
  readonly name: string;
  readonly relPath: string;
  readonly kind: FilesEntryKind;
}

export function compareEntries(left: RawDirEntry, right: RawDirEntry): number {
  const leftDir = left.kind === "dir" ? 0 : 1;
  const rightDir = right.kind === "dir" ? 0 : 1;
  if (leftDir !== rightDir) return leftDir - rightDir;
  const cmp = left.name.toLowerCase().localeCompare(right.name.toLowerCase(), "en");
  if (cmp !== 0) return cmp;
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
}

interface ParsedLsFilesStage {
  readonly paths: Map<string, FilesEntryKind>;
}

export function parseLsFilesStage(stdout: string): ParsedLsFilesStage {
  const paths = new Map<string, FilesEntryKind>();
  if (stdout.length === 0) return { paths };
  for (const record of stdout.split("\0")) {
    if (record.length === 0) continue;
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const meta = record.slice(0, tab);
    const rawPath = record.slice(tab + 1);
    const checked = validateRelativePath(rawPath);
    if (!checked.ok || checked.path.length === 0) continue;
    const mode = meta.slice(0, 6);
    const kind: FilesEntryKind = mode === "120000" ? "symlink" : "file";
    paths.set(checked.path, kind);
  }
  return { paths };
}

export function parseNulPathList(stdout: string): readonly string[] {
  if (stdout.length === 0) return [];
  const out: string[] = [];
  for (const raw of stdout.split("\0")) {
    if (raw.length === 0) continue;
    out.push(raw);
  }
  return out;
}

export interface TreeNode {
  readonly children: Map<string, { kind: FilesEntryKind; node?: TreeNode }>;
}

export function createTreeNode(): TreeNode {
  return { children: new Map() };
}

export function insertPathIntoSubtree(
  rootNode: TreeNode,
  segments: readonly string[],
  leafKind: FilesEntryKind,
): void {
  let cursor = rootNode;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg || seg === ".git") return;
    const isLast = i === segments.length - 1;
    const existing = cursor.children.get(seg);
    if (isLast) {
      if (!existing) {
        cursor.children.set(seg, {
          kind: leafKind,
          ...(leafKind === "dir" ? { node: createTreeNode() } : {}),
        });
      }
      return;
    }
    if (!existing) {
      const nextNode = createTreeNode();
      cursor.children.set(seg, { kind: "dir", node: nextNode });
      cursor = nextNode;
    } else if (existing.kind === "dir") {
      if (!existing.node) {
        const nextNode = createTreeNode();
        existing.node = nextNode;
      }
      cursor = existing.node;
    } else {
      return;
    }
  }
}

export function compactFromTreeNode(
  parentRelPath: string,
  firstName: string,
  firstNode: TreeNode | undefined,
  maxDepth: number,
): { readonly name: string; readonly path: string; readonly chain?: readonly string[] } {
  const segments: string[] = [firstName];
  let currentRel = parentRelPath === "" ? firstName : `${parentRelPath}/${firstName}`;
  let cursor = firstNode;

  while (segments.length < maxDepth && cursor && cursor.children.size === 1) {
    const sole = cursor.children.entries().next().value;
    if (!sole) break;
    const [childName, childMeta] = sole;
    if (childMeta.kind !== "dir" || !childMeta.node) break;
    segments.push(childName);
    currentRel = `${currentRel}/${childName}`;
    cursor = childMeta.node;
  }

  return segments.length > 1
    ? { name: segments.join("/"), path: currentRel, chain: segments }
    : { name: firstName, path: currentRel };
}
