import { useStore } from "@sigo/state/react";
import type { Workspace } from "@sigo/workspaces/contract";
import {
  createWorkspacesApi,
  workspacesQueryKeys,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { useQueryClient } from "@tanstack/react-query";

import { useAccountTransport } from "../account/account-transport.ts";

/** Workspace API for the signed-in Account on the workbench Service, or undefined while signed out. */
export function useWorkspacesApi(): WorkspacesApi | undefined {
  const transport = useAccountTransport();
  return transport && createWorkspacesApi(transport);
}

const NO_MEMBERSHIPS: readonly string[] = [];

/**
 * Ids of the Workspaces the signed-in Account belongs to, read from the cached Workspace list only: never fetches,
 * so the Command palette can gate cached Workspace items without a request. Empty while signed out or uncached.
 */
export function useCachedWorkspaceMemberships(): readonly string[] {
  return useCachedWorkspaceMembershipList() ?? NO_MEMBERSHIPS;
}

/** Same cached read, but undefined until the Workspace list has been loaded, so callers can tell "none" from "unknown". */
export function useCachedWorkspaceMembershipList(): readonly string[] | undefined {
  return useCachedWorkspaceList()?.map(({ id }) => id);
}

/** The cached Workspace list itself (never fetches), or undefined while signed out or uncached. */
export function useCachedWorkspaceList(): readonly Workspace[] | undefined {
  const api = useWorkspacesApi();
  const queryClient = useQueryClient();
  // Read the cache directly instead of adding an observer, so no fetch can ever be attributed to this read.
  const read = () =>
    api ? queryClient.getQueryData<Workspace[]>(workspacesQueryKeys.list(api.origin)) : undefined;
  return useStore(
    {
      subscribe: (listener) => queryClient.getQueryCache().subscribe(listener),
      getState: read,
      getInitialState: read,
    },
    (data) => data,
  );
}
