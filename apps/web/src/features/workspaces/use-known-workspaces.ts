import { useWorkspaces } from "@sigo/workspaces/headless";
import { useEffect } from "react";

import { readCachedWorkspaces, writeCachedWorkspaces } from "../tasks/index.ts";
import { useWorkspacesApi } from "./workspaces-api.ts";

/** The Workspaces of the account: those of the Service, else those this device knew last. */
export function useKnownWorkspaces(
  api: { readonly origin: string },
  { data, isSuccess }: Pick<ReturnType<typeof useWorkspaces>, "data" | "isSuccess">,
) {
  const cachedList = readCachedWorkspaces(api.origin);
  useEffect(() => {
    if (isSuccess && data) writeCachedWorkspaces(api.origin, data);
  }, [api.origin, isSuccess, data]);
  return {
    list: data ?? cachedList ?? [],
    hasCachedList: !isSuccess && cachedList !== undefined && cachedList.length > 0,
  };
}

/**
 * The Workspaces of the account on a page that is not of a Workspace, such as Explainers. It loads the list when
 * nothing else has, because a link to a Workspace page needs the address.
 */
export function useLinkedWorkspaces() {
  const api = useWorkspacesApi();
  const query = useWorkspaces(api);
  return { query, list: query.data ?? (api && readCachedWorkspaces(api.origin)) };
}
