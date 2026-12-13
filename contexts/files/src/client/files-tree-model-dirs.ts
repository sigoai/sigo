import type { FilesAgentWrite, FilesChangesSnapshot, FilesDirEntry } from "../contract.ts";
import { buildChangesIndex } from "./files-changes-projection.ts";
import { emit } from "./files-tree-model-snapshot.ts";
import { indexAgentWrites, sameAgentWrites } from "./files-tree-model-types.ts";
import type { DirectoryLoadState, FilesTreeModelContext } from "./files-tree-model-types.ts";

// Files tree directory load state, changes, and agent writes (ADR-0039, SIGO-420).

export function markDirLoading(ctx: FilesTreeModelContext, rootKey: string, dirPath: string): void {
  const state = ctx.roots.get(rootKey);
  if (!state) return;
  const existing = state.directories.get(dirPath);
  if (existing?.status === "loading") return;
  state.directories.set(dirPath, { status: "loading" });
  emit(ctx);
}

export function setDirLoaded(
  ctx: FilesTreeModelContext,
  rootKey: string,
  dirPath: string,
  entries: readonly FilesDirEntry[],
  truncated: boolean,
): void {
  const state = ctx.roots.get(rootKey);
  if (!state) return;
  ctx.directoryVersion += 1;
  state.directories.set(dirPath, { status: "loaded", entries, truncated });
  if (dirPath === "" && state.focusedPath === null && entries.length > 0) {
    const first = entries[0];
    if (first) state.focusedPath = first.path;
  }
  emit(ctx);
}

export function setDirError(
  ctx: FilesTreeModelContext,
  rootKey: string,
  dirPath: string,
  message: string,
): void {
  const state = ctx.roots.get(rootKey);
  if (!state) return;
  state.directories.set(dirPath, { status: "error", message });
  emit(ctx);
}

export function evictDir(ctx: FilesTreeModelContext, rootKey: string, dirPath: string): void {
  const state = ctx.roots.get(rootKey);
  if (!state || !state.directories.has(dirPath)) return;
  ctx.directoryVersion += 1;
  state.directories.delete(dirPath);
  state.expanded.delete(dirPath);
  emit(ctx);
}

export function getDirState(
  ctx: FilesTreeModelContext,
  rootKey: string,
  dirPath: string,
): DirectoryLoadState | undefined {
  return ctx.roots.get(rootKey)?.directories.get(dirPath);
}

export function getLoadedDirs(ctx: FilesTreeModelContext, rootKey: string): readonly string[] {
  const state = ctx.roots.get(rootKey);
  if (!state) return [];
  const loaded: string[] = [];
  for (const [dirPath, dirState] of state.directories) {
    if (dirState.status === "loaded") {
      loaded.push(dirPath);
    }
  }
  return loaded.sort();
}

export function getAffectedLoadedDirs(
  ctx: FilesTreeModelContext,
  rootKey: string,
  changedDirs: readonly string[],
  overflow?: boolean,
): readonly string[] {
  const state = ctx.roots.get(rootKey);
  if (!state) return [];
  if (overflow) {
    const allLoaded: string[] = [];
    for (const [dirPath, dirState] of state.directories) {
      if (dirState.status === "loaded") allLoaded.push(dirPath);
    }
    return allLoaded.sort();
  }
  if (changedDirs.length === 0) return [];
  const changedSet = new Set(changedDirs);
  const affected: string[] = [];

  for (const [dirPath, dirState] of state.directories) {
    if (dirState.status !== "loaded") continue;
    if (changedSet.has(dirPath)) {
      affected.push(dirPath);
      continue;
    }
    // Check if any compacted single-child directory chain under `dirPath` was split or mutated.
    let hitsCompactedChain = false;
    for (const entry of dirState.entries) {
      if (entry.kind !== "dir" || !entry.chain || entry.chain.length < 2) continue;
      let prefix = dirPath;
      for (let i = 0; i < entry.chain.length - 1; i += 1) {
        const segment = entry.chain[i];
        if (!segment) continue;
        prefix = prefix === "" ? segment : `${prefix}/${segment}`;
        if (changedSet.has(prefix)) {
          hitsCompactedChain = true;
          break;
        }
      }
      if (hitsCompactedChain) break;
    }
    if (hitsCompactedChain) {
      affected.push(dirPath);
    }
  }

  return affected.sort();
}

export function updateRootBranch(
  ctx: FilesTreeModelContext,
  rootKey: string,
  branch: string | null,
): void {
  const state = ctx.roots.get(rootKey);
  if (!state || state.info.branch === branch) return;
  state.info = { ...state.info, branch };
  emit(ctx);
}

export function setRootChanges(
  ctx: FilesTreeModelContext,
  rootKey: string,
  snapshot: FilesChangesSnapshot,
): void {
  const state = ctx.roots.get(rootKey);
  if (!state) return;
  state.changes = snapshot;
  state.changesIndex = buildChangesIndex(snapshot.entries);
  emit(ctx);
}

export function setRootAgentWrites(
  ctx: FilesTreeModelContext,
  rootKey: string,
  writes: readonly FilesAgentWrite[],
): void {
  const state = ctx.roots.get(rootKey);
  if (!state) return;
  if (sameAgentWrites(state.agentWrites, writes)) return;
  state.agentWrites = indexAgentWrites(state.agentWrites, writes);
  emit(ctx);
}

export function setRootAgentWritesByHandle(
  ctx: FilesTreeModelContext,
  rootHandle: string,
  writes: readonly FilesAgentWrite[],
): void {
  let changed = false;
  for (const state of ctx.roots.values()) {
    if (state.info.handle !== rootHandle) continue;
    if (sameAgentWrites(state.agentWrites, writes)) continue;
    state.agentWrites = indexAgentWrites(state.agentWrites, writes);
    changed = true;
  }
  if (changed) emit(ctx);
}

export function getAgentWriteForHandle(
  ctx: FilesTreeModelContext,
  rootHandle: string,
  path: string,
): FilesAgentWrite | undefined {
  if (ctx.offline) return undefined;
  for (const state of ctx.roots.values()) {
    if (state.info.handle === rootHandle) {
      return state.agentWrites.get(path);
    }
  }
  return undefined;
}
