import { queryKeys } from "@sigo/state/react";

import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";

export function layoutKey(client: EnvironmentClient | undefined, coreId: string) {
  return queryKeys.environment(client ? environmentKey(client.target) : "", "layout", coreId);
}

export function layoutLiveKey(client: EnvironmentClient | undefined, coreId: string) {
  return queryKeys.environment(client ? environmentKey(client.target) : "", "layout-live", coreId);
}

/** Layout queries whose `/api/layout/watch` push is live, by hashed query key (written by `useLayoutLiveBatch`). */
const pushedLayouts = new Set<string>();

export function setLayoutPushLive(key: readonly unknown[], live: boolean): void {
  if (live) pushedLayouts.add(JSON.stringify(key));
  else pushedLayouts.delete(JSON.stringify(key));
}

export function isLayoutPushLive(key: readonly unknown[]): boolean {
  return pushedLayouts.has(JSON.stringify(key));
}
