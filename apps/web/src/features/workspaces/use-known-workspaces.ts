import type { useWorkspaces } from "@sigo/workspaces/headless";
import { useEffect } from "react";

import { readCachedWorkspaces, writeCachedWorkspaces } from "../tasks/index.ts";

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
