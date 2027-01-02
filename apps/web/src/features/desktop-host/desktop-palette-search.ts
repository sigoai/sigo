import {
  buildPageAddress,
  compareMatches,
  matchedLabels,
  matchItem,
  type ItemMatch,
  type ItemRef,
  type MatchableItem,
  type PaletteItem,
  prepareQuery,
  type PreparedQuery,
} from "@sigo/commands";
import type { DesktopBridgePaletteSearchResultItemInput } from "@sigo/desktop-bridge";

// Native Desktop Command palette search over `sigo.desktop_bridge.v1` (`PaletteSearchRequest`):
// projects already-loaded Web palette sources (open Workspace Tasks, Projects and Documents, Explainers) into
// bridge result items. Nothing here fetches; kinds without loaded data are simply omitted.
// `useDesktopPaletteAnswers` adds the Tasks that the Service finds in other Workspaces. They match as in the
// palette of a browser, and the best come first, because native asks for a few only.

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

export interface DesktopPaletteExplainerRow {
  readonly id: string;
  readonly title: string;
}

interface PaletteWorkspace {
  readonly name: string;
  readonly address: string;
}

export interface DesktopPaletteSearchSources {
  /** Task palette items from the open Workspace's local replica; empty outside Workspaces. */
  readonly taskItems: readonly PaletteItem[];
  /** Workspace palette items from the open Workspace; only `project` and `document` refs are used. */
  readonly workspaceItems: readonly PaletteItem[];
  readonly explainers: readonly DesktopPaletteExplainerRow[];
  /** The open Workspace. Without it there is no address for its Tasks, Projects and Documents. */
  readonly workspace?: PaletteWorkspace | undefined;
  /** Route key (identifier or id) for a Task in the open Workspace. */
  readonly taskRouteKey?: ((taskId: string) => string | undefined) | undefined;
  /** Reference in the canonical link of a Project or Document, which its page puts in the route. */
  readonly linkReference?: ((ref: ItemRef) => string | undefined) | undefined;
}

export function clampPaletteSearchLimit(limit: number): number {
  return Math.max(1, Math.min(limit || DEFAULT_LIMIT, MAX_LIMIT));
}

function findItems<T extends MatchableItem>(
  query: PreparedQuery,
  items: readonly T[],
): { readonly item: T; readonly match: ItemMatch }[] {
  const found = items.flatMap((item) => {
    const match = matchItem(query, item);
    return match ? [{ item, match }] : [];
  });
  return found.sort((a, b) => compareMatches(a.match, b.match));
}

interface FoundTask {
  readonly item: PaletteItem;
  readonly match: ItemMatch;
}

function taskResult(
  { item, match }: FoundTask,
  workspace: PaletteWorkspace,
  routeKey: ((taskId: string) => string | undefined) | undefined,
): DesktopBridgePaletteSearchResultItemInput | undefined {
  const { ref } = item;
  if (ref.kind !== "task") return undefined;
  const labels = matchedLabels(item, match);
  return {
    kind: "task",
    id: ref.taskId,
    title: item.title,
    subtitle: item.subtitle ?? "Task",
    route: buildPageAddress({
      kind: "task",
      address: workspace.address,
      taskId: routeKey?.(ref.taskId) ?? ref.taskId,
    }),
    workspaceId: ref.workspaceId,
    workspaceName: workspace.name,
    ...(labels.length > 0 && { labels: labels.map(({ name, color }) => ({ name, color })) }),
  };
}

function taskResults(
  query: PreparedQuery,
  { taskItems, workspace, taskRouteKey }: DesktopPaletteSearchSources,
): DesktopBridgePaletteSearchResultItemInput[] {
  if (!workspace) return [];
  return findItems(query, taskItems)
    .map((found) => taskResult(found, workspace, taskRouteKey))
    .filter((result) => result !== undefined);
}

/** Tasks that the Service found, in Workspaces whose address is known, `without` those that this device has. */
export function serviceTaskResults(
  query: string,
  limit: number,
  found: {
    readonly items: readonly PaletteItem[];
    readonly routeKey: (taskId: string) => string | undefined;
    readonly workspaces: readonly (PaletteWorkspace & { readonly id: string })[];
    readonly without: ReadonlySet<string>;
  },
): DesktopBridgePaletteSearchResultItemInput[] {
  const workspaces = new Map(found.workspaces.map((workspace) => [workspace.id, workspace]));
  return findItems(prepareQuery(query), found.items)
    .map((task) => {
      const { ref } = task.item;
      const workspace = ref.kind === "task" ? workspaces.get(ref.workspaceId) : undefined;
      return workspace && taskResult(task, workspace, found.routeKey);
    })
    .filter((result) => result !== undefined)
    .filter(({ id }) => !found.without.has(id))
    .slice(0, clampPaletteSearchLimit(limit));
}

function projectResults(
  query: PreparedQuery,
  sources: DesktopPaletteSearchSources,
): DesktopBridgePaletteSearchResultItemInput[] {
  const results: DesktopBridgePaletteSearchResultItemInput[] = [];
  const { workspace } = sources;
  if (!workspace) return results;
  for (const { item } of findItems(query, sources.workspaceItems)) {
    const { ref } = item;
    if (ref.kind !== "project") continue;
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
  query: PreparedQuery,
  sources: DesktopPaletteSearchSources,
): DesktopBridgePaletteSearchResultItemInput[] {
  const results: DesktopBridgePaletteSearchResultItemInput[] = [];
  const { workspace } = sources;
  if (!workspace) return results;
  for (const { item } of findItems(query, sources.workspaceItems)) {
    const { ref } = item;
    if (ref.kind !== "document") continue;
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
  query: PreparedQuery,
  sources: DesktopPaletteSearchSources,
): DesktopBridgePaletteSearchResultItemInput[] {
  const results: DesktopBridgePaletteSearchResultItemInput[] = [];
  for (const { item: row } of findItems(query, sources.explainers)) {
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
  text: string,
  limit: number,
  sources: DesktopPaletteSearchSources,
): DesktopBridgePaletteSearchResultItemInput[] {
  const query = prepareQuery(text);
  const max = clampPaletteSearchLimit(limit);
  const groups = [
    taskResults(query, sources),
    projectResults(query, sources),
    documentResults(query, sources),
    explainerResults(query, sources),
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
