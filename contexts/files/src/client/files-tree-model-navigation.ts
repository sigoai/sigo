import { activeState, emit, entryRows, isFilterNarrowing } from "./files-tree-model-snapshot.ts";
import type { FilesArrowOutcome, FilesTreeModelContext } from "./files-tree-model-types.ts";

// Files tree keyboard navigation, selection, focus, and scrolling (ADR-0039, SIGO-420).

export function setExpanded(
  ctx: FilesTreeModelContext,
  dirPath: string,
  expanded: boolean,
): boolean {
  const state = activeState(ctx);
  if (!state) return false;
  if (isFilterNarrowing(ctx)) {
    const currentlyExpanded = !state.filterCollapsed.has(dirPath);
    if (currentlyExpanded === expanded) return false;
    if (expanded) state.filterCollapsed.delete(dirPath);
    else state.filterCollapsed.add(dirPath);
    emit(ctx);
    return true;
  }
  if (ctx.changedOnly) {
    const currentlyExpanded = !state.changedCollapsed.has(dirPath);
    if (currentlyExpanded === expanded) return false;
    if (expanded) state.changedCollapsed.delete(dirPath);
    else state.changedCollapsed.add(dirPath);
    emit(ctx);
    return true;
  }
  const has = state.expanded.has(dirPath);
  if (has === expanded) return false;
  if (expanded) state.expanded.add(dirPath);
  else state.expanded.delete(dirPath);
  emit(ctx);
  return true;
}

export function toggleExpanded(ctx: FilesTreeModelContext, dirPath: string): boolean {
  const state = activeState(ctx);
  if (!state) return false;
  if (isFilterNarrowing(ctx)) {
    const next = state.filterCollapsed.has(dirPath);
    if (next) state.filterCollapsed.delete(dirPath);
    else state.filterCollapsed.add(dirPath);
    emit(ctx);
    return next;
  }
  if (ctx.changedOnly) {
    const next = state.changedCollapsed.has(dirPath);
    if (next) state.changedCollapsed.delete(dirPath);
    else state.changedCollapsed.add(dirPath);
    emit(ctx);
    return next;
  }
  const next = !state.expanded.has(dirPath);
  if (next) state.expanded.add(dirPath);
  else state.expanded.delete(dirPath);
  emit(ctx);
  return next;
}

export function select(ctx: FilesTreeModelContext, path: string | null): void {
  const state = activeState(ctx);
  if (!state) return;
  if (state.selectedPath === path && state.focusedPath === path) return;
  state.selectedPath = path;
  if (path !== null) state.focusedPath = path;
  emit(ctx);
}

export function focus(ctx: FilesTreeModelContext, path: string | null): void {
  const state = activeState(ctx);
  if (!state || state.focusedPath === path) return;
  state.focusedPath = path;
  emit(ctx);
}

export function setScrollOffset(ctx: FilesTreeModelContext, offset: number): void {
  const state = activeState(ctx);
  if (!state) return;
  const clamped = Math.max(0, offset);
  if (isFilterNarrowing(ctx)) {
    if (state.filterScrollOffset === clamped) return;
    state.filterScrollOffset = clamped;
    ctx.store.setState({ scrollOffset: clamped });
    return;
  }
  if (state.scrollOffset === clamped) return;
  state.scrollOffset = clamped;
  ctx.store.setState({ scrollOffset: clamped });
}

export function moveFocus(
  ctx: FilesTreeModelContext,
  direction: "next" | "prev" | "first" | "last",
): string | null {
  const state = activeState(ctx);
  const rows = entryRows(ctx);
  if (!state || rows.length === 0) return null;
  const currentIndex = state.focusedPath
    ? rows.findIndex((r) => r.entry.path === state.focusedPath)
    : -1;
  let targetIndex: number;
  if (direction === "first") targetIndex = 0;
  else if (direction === "last") targetIndex = rows.length - 1;
  else if (direction === "next")
    targetIndex = currentIndex < 0 ? 0 : Math.min(rows.length - 1, currentIndex + 1);
  else targetIndex = currentIndex < 0 ? 0 : Math.max(0, currentIndex - 1);

  const target = rows[targetIndex];
  if (!target) return null;
  state.focusedPath = target.entry.path;
  emit(ctx);
  return target.entry.path;
}

export function handleRightArrow(ctx: FilesTreeModelContext): FilesArrowOutcome {
  const state = activeState(ctx);
  const rows = entryRows(ctx);
  if (!state || rows.length === 0) return { action: "none", path: null };
  const idx = rows.findIndex((r) => r.entry.path === state.focusedPath);
  const current = idx >= 0 ? rows[idx] : rows[0];
  if (!current || current.entry.kind !== "dir") return { action: "none", path: null };

  if (!current.expanded) {
    if (isFilterNarrowing(ctx)) state.filterCollapsed.delete(current.entry.path);
    else if (ctx.changedOnly) state.changedCollapsed.delete(current.entry.path);
    else state.expanded.add(current.entry.path);
    state.focusedPath = current.entry.path;
    emit(ctx);
    return { action: "expand", path: current.entry.path };
  }

  const nextRow = rows[idx + 1];
  if (nextRow && nextRow.level > current.level) {
    state.focusedPath = nextRow.entry.path;
    emit(ctx);
    return { action: "focus-child", path: nextRow.entry.path };
  }
  return { action: "none", path: null };
}

export function handleLeftArrow(ctx: FilesTreeModelContext): FilesArrowOutcome {
  const state = activeState(ctx);
  const rows = entryRows(ctx);
  if (!state || rows.length === 0) return { action: "none", path: null };
  const idx = rows.findIndex((r) => r.entry.path === state.focusedPath);
  const current = idx >= 0 ? rows[idx] : undefined;
  if (!current) return { action: "none", path: null };

  if (current.entry.kind === "dir" && current.expanded) {
    if (isFilterNarrowing(ctx)) state.filterCollapsed.add(current.entry.path);
    else if (ctx.changedOnly) state.changedCollapsed.add(current.entry.path);
    else state.expanded.delete(current.entry.path);
    emit(ctx);
    return { action: "collapse", path: current.entry.path };
  }

  if (current.parentPath !== "") {
    state.focusedPath = current.parentPath;
    emit(ctx);
    return { action: "focus-parent", path: current.parentPath };
  }
  return { action: "none", path: null };
}

export function typeAhead(ctx: FilesTreeModelContext, query: string): string | null {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return null;
  const state = activeState(ctx);
  const rows = entryRows(ctx);
  if (!state || rows.length === 0) return null;
  const currentIndex = state.focusedPath
    ? rows.findIndex((r) => r.entry.path === state.focusedPath)
    : -1;
  const start = currentIndex >= 0 ? (currentIndex + 1) % rows.length : 0;
  for (let offset = 0; offset < rows.length; offset += 1) {
    const candidate = rows[(start + offset) % rows.length];
    if (!candidate) continue;
    if (candidate.entry.name.toLowerCase().startsWith(trimmed)) {
      state.focusedPath = candidate.entry.path;
      emit(ctx);
      return candidate.entry.path;
    }
  }
  return null;
}
