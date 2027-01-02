import { buildPageAddress, normalizeQuery, type ItemRef, type PaletteItem } from "@sigo/commands";
import type { DesktopBridgePaletteSearchResultItemInput } from "@sigo/desktop-bridge";

// Native Desktop Command palette search over `sigo.desktop_bridge.v1` (`PaletteSearchRequest`):
// projects already-loaded Web palette sources (open Workspace Tasks, Projects and Documents, Explainers) into
// bridge result items. Nothing here fetches; kinds without loaded data are simply omitted.

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

export interface DesktopPaletteExplainerRow {
  readonly id: string;
  readonly title: string;
}

export interface DesktopPaletteSearchSources {
  /** Task palette items from the open Workspace's local replica; empty outside Workspaces. */
  readonly taskItems: readonly PaletteItem[];
  /** Workspace palette items from the open Workspace; only `project` and `document` refs are used. */
  readonly workspaceItems: readonly PaletteItem[];
  readonly explainers: readonly DesktopPaletteExplainerRow[];
  /** The open Workspace. Without it there is no address for its Tasks, Projects and Documents. */
  readonly workspace?: { readonly name: string; readonly address: string } | undefined;
  /** Route key (identifier or id) for a Task in the open Workspace. */
  readonly taskRouteKey?: ((taskId: string) => string | undefined) | undefined;
  /** Reference in the canonical link of a Project or Document, which its page puts in the route. */
  readonly linkReference?: ((ref: ItemRef) => string | undefined) | undefined;
}

export function clampPaletteSearchLimit(limit: number): number {
  return Math.max(1, Math.min(limit || DEFAULT_LIMIT, MAX_LIMIT));
}

function matchesNeedle(needle: string, item: PaletteItem): boolean {
  if (!needle) return true;
  if (normalizeQuery(item.title).includes(needle)) return true;
  return item.searchTerms.some((term) => normalizeQuery(term).includes(needle));
}

function taskResults(
  needle: string,
  sources: DesktopPaletteSearchSources,
): DesktopBridgePaletteSearchResultItemInput[] {
  const results: DesktopBridgePaletteSearchResultItemInput[] = [];
  const { workspace } = sources;
  if (!workspace) return results;
  for (const item of sources.taskItems) {
    const { ref } = item;
    if (ref.kind !== "task" || !matchesNeedle(needle, item)) continue;
    const routeKey = sources.taskRouteKey?.(ref.taskId) ?? ref.taskId;
    results.push({
      kind: "task",
      id: ref.taskId,
      title: item.title,
      subtitle: item.subtitle ?? "Task",
      route: buildPageAddress({ kind: "task", address: workspace.address, taskId: routeKey }),
      workspaceId: ref.workspaceId,
      workspaceName: workspace.name,
    });
  }
  return results;
}

function projectResults(
  needle: string,
  sources: DesktopPaletteSearchSources,
): DesktopBridgePaletteSearchResultItemInput[] {
  const results: DesktopBridgePaletteSearchResultItemInput[] = [];
  const { workspace } = sources;
  if (!workspace) return results;
  for (const item of sources.workspaceItems) {
    const { ref } = item;
    if (ref.kind !== "project" || !matchesNeedle(needle, item)) continue;
    const reference = sources.linkReference?.(ref) ?? ref.projectId;
    results.push({
      kind: "project",
      id: ref.projectId,
      title: item.title,
      subtitle: item.subtitle ?? "Project",
      route: buildPageAddress({ kind: "project", address: workspace.address, project: reference }),
      workspaceId: ref.workspaceId,
      workspaceName: workspace.name,
    });
  }
  return results;
}

function documentResults(
  needle: string,
  sources: DesktopPaletteSearchSources,
): DesktopBridgePaletteSearchResultItemInput[] {
  const results: DesktopBridgePaletteSearchResultItemInput[] = [];
  const { workspace } = sources;
  if (!workspace) return results;
  for (const item of sources.workspaceItems) {
    const { ref } = item;
    if (ref.kind !== "document" || !matchesNeedle(needle, item)) continue;
    const reference = sources.linkReference?.(ref) ?? ref.documentId;
    results.push({
      kind: "document",
      id: ref.documentId,
      title: item.title,
      subtitle: item.subtitle ?? "Document",
      route: buildPageAddress({
        kind: "document",
        address: workspace.address,
        document: reference,
      }),
      workspaceId: ref.workspaceId,
      workspaceName: workspace.name,
    });
  }
  return results;
}

function explainerResults(
  needle: string,
  sources: DesktopPaletteSearchSources,
): DesktopBridgePaletteSearchResultItemInput[] {
  const results: DesktopBridgePaletteSearchResultItemInput[] = [];
  for (const row of sources.explainers) {
    if (needle && !normalizeQuery(row.title).includes(needle)) continue;
    results.push({
      kind: "explainer",
      id: row.id,
      title: row.title,
      subtitle: "Explainer",
      route: buildPageAddress({ kind: "explainer", explainerId: row.id }),
    });
  }
  return results;
}

/**
 * Searches loaded Tasks, Projects, Documents, and Explainers for a native palette request. Kinds are merged
 * round-robin so one large kind never starves the others within `limit`.
 */
export function searchDesktopPaletteItems(
  query: string,
  limit: number,
  sources: DesktopPaletteSearchSources,
): DesktopBridgePaletteSearchResultItemInput[] {
  const needle = normalizeQuery(query);
  const max = clampPaletteSearchLimit(limit);
  const groups = [
    taskResults(needle, sources),
    projectResults(needle, sources),
    documentResults(needle, sources),
    explainerResults(needle, sources),
  ];
  const merged: DesktopBridgePaletteSearchResultItemInput[] = [];
  for (let index = 0; merged.length < max; index += 1) {
    let added = false;
    for (const group of groups) {
      const next = group[index];
      if (!next) continue;
      added = true;
      merged.push(next);
      if (merged.length >= max) break;
    }
    if (!added) break;
  }
  return merged;
}
