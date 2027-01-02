import type {
  DesktopBridgePaletteSearchRequestEvent,
  DesktopBridgePaletteSearchResultItemInput,
} from "@sigo/desktop-bridge";
import { isTaskSearchQuery } from "@sigo/tasks/contract";
import { workspacesQueryKeys } from "@sigo/workspaces/headless";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { usePaletteAccount } from "../preferences/palette-account.ts";
import { useTaskSearchSource } from "../tasks/index.ts";
import { useWorkspacesApi } from "../workspaces/workspaces-api.ts";
import type { DesktopHost } from "./desktop-host.ts";
import {
  searchDesktopPaletteItems,
  serviceTaskResults,
  type DesktopPaletteSearchSources,
} from "./desktop-palette-search.ts";

/**
 * Answers the searches of the native Command palette. What this page has loaded is sent at once. When the Service
 * finds Tasks of other Workspaces, the same answer goes out again with them added, unless a newer search came. It
 * also goes out again when it changes later, as when a Workspace is joined.
 */
export function useDesktopPaletteAnswers(
  desktopHost: DesktopHost | undefined,
  sources: DesktopPaletteSearchSources,
): void {
  const loaded = useRef(sources);
  useEffect(() => {
    loaded.current = sources;
  }, [sources]);

  const sent = useRef<{ readonly requestId: string; readonly items: string }>(undefined);
  const [request, setRequest] = useState<DesktopBridgePaletteSearchRequestEvent>();
  useEffect(
    () =>
      desktopHost?.onPaletteSearchRequest((next) => {
        const items = searchDesktopPaletteItems(next.query, next.limit, loaded.current);
        desktopHost.respondPaletteSearch({ requestId: next.requestId, query: next.query, items });
        sent.current = { requestId: next.requestId, items: JSON.stringify(items) };
        setRequest(next);
      }),
    [desktopHost],
  );

  const query = request?.query ?? "";
  const api = useWorkspacesApi();
  // A link to a Task needs the address of its Workspace.
  const { data: workspaces } = useQuery({
    ...api?.utils.list.queryOptions(),
    queryKey: workspacesQueryKeys.list(api?.origin ?? ""),
    enabled: api !== undefined && isTaskSearchQuery(query),
  });
  const found = useTaskSearchSource({
    open: workspaces !== undefined,
    query,
    scope: undefined,
    accountId: usePaletteAccount()?.accountId,
    memory: undefined,
  });
  useEffect(() => {
    if (!desktopHost || !request || !workspaces || !found.answered) return;
    // A newer search came, and its render is still to come.
    if (sent.current?.requestId !== request.requestId) return;
    const { taskItems } = loaded.current;
    const local = searchDesktopPaletteItems(request.query, request.limit, loaded.current);
    const items: DesktopBridgePaletteSearchResultItemInput[] = [
      ...local,
      ...serviceTaskResults(request.query, request.limit, {
        items: found.items,
        routeKey: found.routeKey,
        workspaces,
        // This device knows its own Tasks best, also those that the query does not find here.
        without: new Set(taskItems.flatMap(({ ref }) => (ref.kind === "task" ? [ref.taskId] : []))),
      }),
    ];
    const shown = JSON.stringify(items);
    if (sent.current.items === shown) return;
    sent.current = { requestId: request.requestId, items: shown };
    desktopHost.respondPaletteSearch({
      requestId: request.requestId,
      query: request.query,
      items,
    });
  }, [desktopHost, request, workspaces, found]);
}
