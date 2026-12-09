import { queryKeys } from "@sigo/state/react";

import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";

export function layoutKey(client: EnvironmentClient | undefined, coreId: string) {
  return queryKeys.environment(client ? environmentKey(client.target) : "", "layout", coreId);
}

export function layoutLiveKey(client: EnvironmentClient | undefined, coreId: string) {
  return queryKeys.environment(client ? environmentKey(client.target) : "", "layout-live", coreId);
}
