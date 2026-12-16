import {
  mergePaletteItems,
  normalizeQuery,
  scopeKey,
  type PaletteItem,
  type Scope,
} from "@sigo/commands";
import { queryKeys } from "@sigo/state/react";
import {
  searchWorkspaceTaskLabels,
  taskLabelsCollectionDescriptor,
  taskLabelGroupsCollectionDescriptor,
  taskStatusesCollectionDescriptor,
  tasksCollectionDescriptor,
} from "@sigo/tasks/client";
import {
  buildTaskLabelIndex,
  countOpenTaskLabels,
  isCanonicalTaskLabel,
  taskLabelPaletteItem,
  taskLabelSearchQuerySchema,
} from "@sigo/tasks/contract";
import { isWorkspaceSyncCollectionReady } from "@sigo/workspaces/client";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { useAccountTransport } from "../account/account-transport.ts";
import { useCachedWorkspaceList } from "../workspaces/workspaces-api.ts";
import { useActiveWorkspaceTasksBridge } from "./active-workspace-tasks-bridge.ts";
import { useCollectionRows } from "./task-palette-items.ts";
import { TASK_SEARCH_DEBOUNCE_MS, useDebouncedSearch } from "./task-search-source.ts";

const EMPTY: readonly never[] = [];

export function useTaskLabelPaletteSource({
  open,
  query,
  accountId,
  scope,
}: {
  readonly open: boolean;
  readonly query: string;
  readonly accountId: string | undefined;
  readonly scope: Scope | undefined;
}): {
  readonly items: readonly PaletteItem[];
  readonly workspaceIds: readonly string[];
} {
  const bridge = useActiveWorkspaceTasksBridge();
  const session = open ? (bridge?.session ?? null) : null;
  const tasks = useCollectionRows(
    session,
    (replica) => replica.getCollection(tasksCollectionDescriptor),
    EMPTY,
  );
  const statuses = useCollectionRows(
    session,
    (replica) => replica.getCollection(taskStatusesCollectionDescriptor),
    EMPTY,
  );
  const labels = useCollectionRows(
    session,
    (replica) => replica.getCollection(taskLabelsCollectionDescriptor),
    EMPTY,
  );
  const groups = useCollectionRows(
    session,
    (replica) => replica.getCollection(taskLabelGroupsCollectionDescriptor),
    EMPTY,
  );
  const workspaceId = bridge?.workspace.id;
  const workspaceName = bridge?.workspace.name;
  // Typing in the palette must reuse the open counts from the 10,000-Task replica.
  const localItems = useMemo(() => {
    if (workspaceId === undefined || workspaceName === undefined || labels.length === 0)
      return EMPTY;
    const counts = countOpenTaskLabels(tasks, statuses, buildTaskLabelIndex(labels));
    const groupNames = new Map(groups.map(({ id, name }) => [id, name]));
    return labels.flatMap((label) => {
      if (!isCanonicalTaskLabel(label) || label.archivedAt !== null) return [];
      const groupName = label.groupId === null ? undefined : groupNames.get(label.groupId);
      return [
        taskLabelPaletteItem({
          workspaceId,
          workspaceName,
          labelId: label.id,
          name: label.name,
          color: label.color,
          ...(groupName !== undefined && { groupName }),
          openCount: counts.get(label.id) ?? 0,
        }),
      ];
    });
  }, [groups, labels, statuses, tasks, workspaceId, workspaceName]);
  const localReady =
    session !== null &&
    isWorkspaceSyncCollectionReady(session.getCollection(tasksCollectionDescriptor)) &&
    isWorkspaceSyncCollectionReady(session.getCollection(taskLabelsCollectionDescriptor)) &&
    isWorkspaceSyncCollectionReady(session.getCollection(taskLabelGroupsCollectionDescriptor));
  const transport = useAccountTransport();
  const workspaces = useCachedWorkspaceList();
  const authorization =
    workspaces
      ?.map(({ id }) => id)
      .toSorted()
      .join(",") ?? "uncached";
  const normalized = normalizeQuery(query);
  const typed =
    open &&
    normalized.length > 0 &&
    (!scope || (scope.kind === "items" && scope.itemKind === "label"));
  const settled = useDebouncedSearch(typed ? normalized : "", TASK_SEARCH_DEBOUNCE_MS);
  const enabled =
    typed &&
    transport !== undefined &&
    accountId !== undefined &&
    taskLabelSearchQuerySchema.safeParse(settled).success;
  const search = useQuery({
    queryKey: queryKeys.service(
      transport?.origin ?? "",
      "label-search",
      accountId ?? "",
      authorization,
      scopeKey(scope),
      settled,
    ),
    queryFn: ({ signal }) => {
      if (!transport) throw new Error("Signed out");
      return searchWorkspaceTaskLabels({
        origin: transport.origin,
        fetch: transport.fetch,
        query: settled,
        signal,
      });
    },
    enabled,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const remoteHits = enabled && settled === normalized ? (search.data?.hits ?? EMPTY) : EMPTY;
  return {
    items: typed
      ? mergePaletteItems(
          localItems,
          remoteHits
            .filter((hit) => !localReady || hit.workspaceId !== workspaceId)
            .map(taskLabelPaletteItem),
        )
      : EMPTY,
    workspaceIds: [...new Set(remoteHits.map(({ workspaceId }) => workspaceId))],
  };
}
