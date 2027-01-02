import type { DesktopBridgePaletteSearchRequestEvent } from "@sigo/desktop-bridge";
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
 * finds Tasks of other Workspaces, the same answer goes out again with them added, unless a newer search came.
 */
export function useDesktopPaletteAnswers(
  desktopHost: DesktopHost | undefined,
  sources: DesktopPaletteSearchSources,
): void {
  const loaded = useRef(sources);
  useEffect(() => {
    loaded.current = sources;
  }, [sources]);

  const [request, setRequest] = useState<DesktopBridgePaletteSearchRequestEvent>();
  useEffect(
    () =>
      desktopHost?.onPaletteSearchRequest((next) => {
        desktopHost.respondPaletteSearch({
          requestId: next.requestId,
          query: next.query,
          items: searchDesktopPaletteItems(next.query, next.limit, loaded.current),
        });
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
  const extended = useRef<DesktopBridgePaletteSearchRequestEvent>(undefined);
  useEffect(() => {
    if (!desktopHost || !request || !workspaces || found.items.length === 0) return;
    // An answer is for one search. A later render has nothing to add to it.
    if (extended.current === request) return;
    extended.current = request;
    const local = searchDesktopPaletteItems(request.query, request.limit, loaded.current);
    desktopHost.respondPaletteSearch({
      requestId: request.requestId,
      query: request.query,
      items: [
        ...local,
        ...serviceTaskResults(request.query, request.limit, {
          items: found.items,
          routeKey: found.routeKey,
          workspaces,
          without: new Set(local.map(({ id }) => id)),
        }),
      ],
    });
  }, [desktopHost, request, workspaces, found]);
}
