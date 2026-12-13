import { captureSavedBeforeFilter, restoreSavedAfterFilter } from "./files-tree-model-flatten.ts";
import { activeState, emit } from "./files-tree-model-snapshot.ts";
import type { FilesFilterResultInput, FilesTreeModelContext } from "./files-tree-model-types.ts";

// Files tree changed-only toggle and filter query state (ADR-0039, SIGO-420).

export function setChangedOnly(ctx: FilesTreeModelContext, nextChangedOnly: boolean): void {
  if (ctx.changedOnly === nextChangedOnly) return;
  ctx.changedOnly = nextChangedOnly;
  emit(ctx);
}

export function toggleChangedOnly(ctx: FilesTreeModelContext): boolean {
  ctx.changedOnly = !ctx.changedOnly;
  emit(ctx);
  return ctx.changedOnly;
}

export function openFilter(ctx: FilesTreeModelContext): void {
  if (ctx.filterOpen) return;
  ctx.filterOpen = true;
  const state = activeState(ctx);
  if (state) {
    captureSavedBeforeFilter(state);
  }
  emit(ctx);
}

export function closeFilter(ctx: FilesTreeModelContext): void {
  if (!ctx.filterOpen && ctx.filterQuery.length === 0) return;
  ctx.filterOpen = false;
  ctx.filterQuery = "";
  for (const state of ctx.roots.values()) {
    restoreSavedAfterFilter(state);
  }
  ctx.scrollRestoreVersion += 1;
  emit(ctx);
}

export function toggleFilter(ctx: FilesTreeModelContext): boolean {
  if (ctx.filterOpen) {
    ctx.filterOpen = false;
    ctx.filterQuery = "";
    for (const state of ctx.roots.values()) {
      restoreSavedAfterFilter(state);
    }
    ctx.scrollRestoreVersion += 1;
  } else {
    ctx.filterOpen = true;
    const state = activeState(ctx);
    if (state) {
      captureSavedBeforeFilter(state);
    }
  }
  emit(ctx);
  return ctx.filterOpen;
}

export function setFilterQuery(ctx: FilesTreeModelContext, query: string): void {
  if (ctx.filterQuery === query) return;
  ctx.filterQuery = query;
  const state = activeState(ctx);
  if (state) {
    state.filterCollapsed.clear();
    state.filterScrollOffset = 0;
    if (query.trim().length === 0) {
      state.filterEntries = [];
      state.filterResultQuery = null;
      state.filterLoading = false;
      state.filterError = null;
      state.filterTotalMatches = 0;
      state.filterTruncated = false;
    }
  }
  emit(ctx);
}

export function setFilterLoading(ctx: FilesTreeModelContext, rootKey: string, query: string): void {
  const trimmed = query.trim();
  if (!ctx.filterOpen || ctx.filterQuery.trim() !== trimmed) return;
  const state = ctx.roots.get(rootKey);
  if (!state) return;
  state.filterLoading = true;
  state.filterError = null;
  if (state.filterResultQuery !== trimmed) {
    state.filterEntries = [];
    state.filterTotalMatches = 0;
    state.filterTruncated = false;
    state.filterResultQuery = trimmed;
  }
  emit(ctx);
}

export function appendFilterChunk(
  ctx: FilesTreeModelContext,
  rootKey: string,
  query: string,
  chunk: FilesFilterResultInput & {
    readonly reset?: boolean | undefined;
    readonly done?: boolean | undefined;
  },
): void {
  const trimmed = query.trim();
  if (!ctx.filterOpen || ctx.filterQuery.trim() !== trimmed) return;
  const state = ctx.roots.get(rootKey);
  if (!state) return;
  if (chunk.reset || state.filterResultQuery !== trimmed) {
    state.filterEntries = [...chunk.entries];
    state.filterResultQuery = trimmed;
  } else {
    state.filterEntries = [...state.filterEntries, ...chunk.entries];
  }
  state.filterTotalMatches = chunk.totalMatches;
  state.filterTruncated = chunk.truncated;
  state.filterError = null;
  if (chunk.done) {
    state.filterLoading = false;
    const firstFile = state.filterEntries[0];
    if (
      firstFile &&
      (!state.focusedPath || !state.filterEntries.some((item) => item.path === state.focusedPath))
    ) {
      state.focusedPath = firstFile.path;
    }
  }
  emit(ctx);
}

export function setFilterResult(
  ctx: FilesTreeModelContext,
  rootKey: string,
  query: string,
  result: FilesFilterResultInput,
): void {
  const trimmed = query.trim();
  if (!ctx.filterOpen || ctx.filterQuery.trim() !== trimmed) return;
  const state = ctx.roots.get(rootKey);
  if (!state) return;
  state.filterEntries = [...result.entries];
  state.filterResultQuery = trimmed;
  state.filterTotalMatches = result.totalMatches;
  state.filterTruncated = result.truncated;
  state.filterLoading = false;
  state.filterError = null;
  const firstFile = state.filterEntries[0];
  if (
    firstFile &&
    (!state.focusedPath || !state.filterEntries.some((item) => item.path === state.focusedPath))
  ) {
    state.focusedPath = firstFile.path;
  }
  emit(ctx);
}

export function setFilterError(
  ctx: FilesTreeModelContext,
  rootKey: string,
  query: string,
  message: string,
): void {
  const trimmed = query.trim();
  if (!ctx.filterOpen || ctx.filterQuery.trim() !== trimmed) return;
  const state = ctx.roots.get(rootKey);
  if (!state) return;
  state.filterLoading = false;
  state.filterError = message;
  emit(ctx);
}
