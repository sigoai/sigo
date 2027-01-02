import {
  normalizeQuery,
  ownerKey,
  recentVisits,
  scopeKey,
  type PaletteItem,
  type PaletteMemory,
  type Scope,
} from "@sigo/commands";
import { queryKeys } from "@sigo/state/react";
import { searchWorkspaceTasks } from "@sigo/tasks/client";
import {
  isTaskSearchQuery,
  TASK_SEARCH_PREFERRED_LIMIT,
  taskSearchPaletteItems,
} from "@sigo/tasks/contract";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useAccountTransport } from "../account/account-transport.ts";
import { useCachedWorkspaceList } from "../workspaces/workspaces-api.ts";

// Remote Palette source for Tasks (ADR-0065, SIGO-742): Tasks of Workspaces this device has not opened come from the
// account-wide Task search while the user types. Opening the palette starts no request; a query needs 2 characters
// (or a Task number digit) and 80 ms of quiet. A response only counts for the normalized query, Scope, account, and
// Workspace membership it was asked for: anything else is cancelled or ignored, so a late answer never shows up under a
// newer query, another account, or after leaving a Workspace.

/** Quiet time after the last keystroke before searching. */
export const TASK_SEARCH_DEBOUNCE_MS = 80;

const NO_ITEMS: readonly PaletteItem[] = [];
const WORKSPACE_OWNER_PREFIX = ownerKey({ kind: "workspace", workspaceId: "" });

export interface TaskSearchSourceInput {
  readonly open: boolean;
  readonly query: string;
  readonly scope: Scope | undefined;
  /** Who is searching; results are kept apart per account. */
  readonly accountId: string | undefined;
  /** Palette memory: its recently used Workspaces are searched first. Only Workspace ids are sent. */
  readonly memory: PaletteMemory | undefined;
}

export interface TaskSearchSource {
  readonly items: readonly PaletteItem[];
  /** Whether the Service has answered the current query. Until then there are no items. */
  readonly answered: boolean;
  /** Workspaces the current response vouches for; used to authorize its items while the Workspace list is uncached. */
  readonly workspaceIds: readonly string[];
  /** Route key (identifier) of a Task in the current response. */
  readonly routeKey: (taskId: string) => string | undefined;
}

export function useDebouncedSearch(value: string, delayMs: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}

/** Whether the palette's current Scope can list Tasks: the root, or the Tasks Scope. */
function scopeListsTasks(scope: Scope | undefined): boolean {
  return !scope || (scope.kind === "items" && scope.itemKind === "task");
}

function recentWorkspaceIds(memory: PaletteMemory | undefined, workspaceIds: readonly string[]) {
  if (!memory) return [];
  const members = new Set(workspaceIds);
  const ids = recentVisits(memory, {
    isOwnerAuthorized: (owner) =>
      owner.startsWith(WORKSPACE_OWNER_PREFIX) &&
      members.has(owner.slice(WORKSPACE_OWNER_PREFIX.length)),
  }).map(({ owner }) => owner.slice(WORKSPACE_OWNER_PREFIX.length));
  return [...new Set(ids)].slice(0, TASK_SEARCH_PREFERRED_LIMIT);
}

export function useTaskSearchSource(input: TaskSearchSourceInput): TaskSearchSource {
  const transport = useAccountTransport();
  const workspaces = useCachedWorkspaceList();
  const normalized = normalizeQuery(input.query);
  const settled = useDebouncedSearch(input.open ? normalized : "", TASK_SEARCH_DEBOUNCE_MS);
  const memberIds = workspaces?.map(({ id }) => id).toSorted() ?? [];
  // Authorization version: a membership change makes earlier answers stale.
  const authorization = workspaces ? memberIds.join(",") : "uncached";
  const scope = scopeKey(input.scope);
  const enabled =
    input.open &&
    transport !== undefined &&
    input.accountId !== undefined &&
    scopeListsTasks(input.scope) &&
    isTaskSearchQuery(settled);
  const search = useQuery({
    queryKey: queryKeys.service(
      transport?.origin ?? "",
      "task-search",
      input.accountId ?? "",
      authorization,
      scope,
      settled,
    ),
    queryFn: ({ signal }) => {
      if (!transport) throw new Error("Signed out");
      return searchWorkspaceTasks({
        origin: transport.origin,
        fetch: transport.fetch,
        query: settled,
        preferredWorkspaceIds: recentWorkspaceIds(input.memory, memberIds),
        signal,
      });
    },
    enabled,
    // Results belong to one keystroke: never retried, refetched, or kept after the palette lets go of them.
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  // The answer counts only for the query on screen now; while a newer query settles, it is ignored.
  const answer = enabled && settled === normalized ? search.data : undefined;
  const answered = answer !== undefined;
  const hits = answer?.hits ?? [];
  if (hits.length === 0)
    return { items: NO_ITEMS, answered, workspaceIds: [], routeKey: () => undefined };
  const names = new Map(workspaces?.map(({ id, name }) => [id, name]));
  const identifiers = new Map(hits.map(({ taskId, identifier }) => [taskId, identifier]));
  return {
    items: taskSearchPaletteItems(hits, (workspaceId) => names.get(workspaceId)),
    answered,
    workspaceIds: [...new Set(hits.map(({ workspaceId }) => workspaceId))],
    routeKey: (taskId) => identifiers.get(taskId),
  };
}
