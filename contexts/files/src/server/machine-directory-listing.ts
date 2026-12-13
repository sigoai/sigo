import type { CoreMachineTarget } from "@sigo/environment/server";

import { validateRelativePath, type FilesDirEntry, type FilesEntryKind } from "../contract.ts";
import {
  compactFromTreeNode,
  compareEntries,
  createTreeNode,
  insertPathIntoSubtree,
  parseLsFilesStage,
  parseNulPathList,
  type RawDirEntry,
} from "./machine-directory-tree.ts";
import { execHardenedGitOrThrow } from "./machine-git-exec.ts";
import { checkAborted } from "./machine-git-exec.ts";
import {
  FilesServiceError,
  type ResolvedWorktreeRoot,
  type WorktreeListOptions,
  type WorktreeListResult,
} from "./worktree-source.ts";

// Remote directory listing via hardened `git ls-files` (ADR-0038, SIGO-427).

async function resolveRemoteIgnoredSet(
  machine: CoreMachineTarget,
  rootPath: string,
  relPaths: readonly string[],
  timeoutSeconds: number,
  signal: AbortSignal,
): Promise<ReadonlySet<string>> {
  if (relPaths.length === 0) return new Set();
  const stdin = `${relPaths.join("\0")}\0`;
  const result = await execHardenedGitOrThrow(
    machine,
    ["check-ignore", "-z", "--stdin"],
    rootPath,
    signal,
    { stdin, timeoutSeconds },
  );
  if (result.code === 0) {
    return new Set(result.stdout.split("\0").filter((item) => item.length > 0));
  }
  // Exit code 1 means none of the candidate paths are ignored.
  return new Set();
}

export async function listRemoteDirectory(
  machine: CoreMachineTarget,
  root: ResolvedWorktreeRoot,
  relativePath: string,
  listOptions: WorktreeListOptions,
  timeoutSeconds: number,
): Promise<WorktreeListResult> {
  const { maxEntries, maxChainDepth, signal } = listOptions;
  checkAborted(signal);
  const checked = validateRelativePath(relativePath);
  if (!checked.ok) {
    throw new FilesServiceError("invalid_path", checked.reason);
  }

  const pathspec = checked.path === "" ? [] : ["--", checked.path];

  const [stageRes, deletedRes, othersRes, ignoredRes] = await Promise.all([
    execHardenedGitOrThrow(
      machine,
      ["ls-files", "-z", "--stage", ...pathspec],
      root.rootPath,
      signal,
      {
        timeoutSeconds,
      },
    ),
    execHardenedGitOrThrow(
      machine,
      ["ls-files", "-z", "--deleted", ...pathspec],
      root.rootPath,
      signal,
      {
        timeoutSeconds,
      },
    ),
    execHardenedGitOrThrow(
      machine,
      ["ls-files", "-z", "--others", "--exclude-standard", ...pathspec],
      root.rootPath,
      signal,
      { timeoutSeconds },
    ),
    execHardenedGitOrThrow(
      machine,
      ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", ...pathspec],
      root.rootPath,
      signal,
      { timeoutSeconds },
    ),
  ]);

  if (
    stageRes.code !== 0 ||
    deletedRes.code !== 0 ||
    othersRes.code !== 0 ||
    ignoredRes.code !== 0
  ) {
    throw new FilesServiceError("unavailable", "Failed to list remote repository directory.");
  }

  const deletedSet = new Set(parseNulPathList(deletedRes.stdout));
  const staged = parseLsFilesStage(stageRes.stdout);
  const untracked = parseNulPathList(othersRes.stdout);
  let ignoredEntries = parseNulPathList(ignoredRes.stdout);

  // When expanding inside an ignored directory, `--directory` collapses the query to `<dir>/`;
  // re-run without `--directory` to list children inside that ignored directory.
  if (
    checked.path !== "" &&
    ignoredEntries.length === 1 &&
    ignoredEntries[0] === `${checked.path}/`
  ) {
    const expandedIgnored = await execHardenedGitOrThrow(
      machine,
      ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", checked.path],
      root.rootPath,
      signal,
      { timeoutSeconds },
    );
    if (expandedIgnored.code === 0) {
      ignoredEntries = parseNulPathList(expandedIgnored.stdout);
    }
  }

  const prefix = checked.path === "" ? "" : `${checked.path}/`;
  const subtree = createTreeNode();
  const ignoredDirect = new Set<string>();
  let exactNonDirMatch = false;

  const addRelative = (fullPath: string, kind: FilesEntryKind, markIgnored: boolean): void => {
    if (checked.path !== "" && fullPath === checked.path) {
      exactNonDirMatch = true;
      return;
    }
    if (prefix !== "" && !fullPath.startsWith(prefix)) return;
    const remainder = prefix === "" ? fullPath : fullPath.slice(prefix.length);
    if (remainder.length === 0) return;
    const segments = remainder.split("/").filter((s) => s.length > 0);
    if (segments.length === 0) return;
    const first = segments[0];
    if (!first || first === ".git") return;
    insertPathIntoSubtree(subtree, segments, kind);
    if (markIgnored) {
      const directRel = checked.path === "" ? first : `${checked.path}/${first}`;
      ignoredDirect.add(directRel);
    }
  };

  for (const [trackedPath, kind] of staged.paths) {
    if (deletedSet.has(trackedPath)) continue;
    addRelative(trackedPath, kind, false);
  }

  for (const rawPath of untracked) {
    const normalized = validateRelativePath(rawPath);
    if (!normalized.ok || normalized.path.length === 0) continue;
    addRelative(normalized.path, "file", false);
  }

  for (const rawIgnored of ignoredEntries) {
    const isDirEntry = rawIgnored.endsWith("/");
    const trimmed = isDirEntry ? rawIgnored.slice(0, -1) : rawIgnored;
    const normalized = validateRelativePath(trimmed);
    if (!normalized.ok || normalized.path.length === 0) continue;
    addRelative(normalized.path, isDirEntry ? "dir" : "file", true);
  }

  if (checked.path !== "" && subtree.children.size === 0) {
    if (exactNonDirMatch) {
      throw new FilesServiceError("not_directory", "Target path is not a directory.");
    }
    throw new FilesServiceError("not_found", "Path not found.");
  }

  const raw: RawDirEntry[] = [];
  for (const [name, meta] of subtree.children) {
    const relPath = checked.path === "" ? name : `${checked.path}/${name}`;
    raw.push({ name, relPath, kind: meta.kind });
  }
  raw.sort(compareEntries);

  const truncated = raw.length > maxEntries;
  const bounded = truncated ? raw.slice(0, maxEntries) : raw;

  const checkedIgnored = await resolveRemoteIgnoredSet(
    machine,
    root.rootPath,
    bounded.map((entry) => entry.relPath),
    timeoutSeconds,
    signal,
  );

  const entries: FilesDirEntry[] = [];
  for (const item of bounded) {
    const isIgnored = checkedIgnored.has(item.relPath) || ignoredDirect.has(item.relPath);
    if (item.kind === "dir" && !isIgnored && maxChainDepth > 1) {
      const compacted = compactFromTreeNode(
        checked.path,
        item.name,
        subtree.children.get(item.name)?.node,
        maxChainDepth,
      );
      entries.push({
        name: compacted.name,
        path: compacted.path,
        kind: "dir",
        ...(compacted.chain && { chain: compacted.chain }),
      });
    } else {
      entries.push({
        name: item.name,
        path: item.relPath,
        kind: item.kind,
        ...(isIgnored && { ignored: true }),
      });
    }
  }

  return { entries, truncated };
}
