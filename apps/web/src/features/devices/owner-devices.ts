import {
  ownerDevicesQueryOptions,
  useOwnerDeviceAction as useSharedOwnerDeviceAction,
  useRefreshOwnerDevices as useSharedRefreshOwnerDevices,
  type AccessScope,
  type OwnerAccessTransport,
} from "@sigo/access/headless";
import { useQuery } from "@tanstack/react-query";

import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";
import { useLocalClient } from "../environment/use-local-environment.ts";

export type { OwnerDeviceAction } from "@sigo/access/headless";

function useOwnerScope(client: EnvironmentClient | undefined): AccessScope {
  return {
    kind: useDesktopBridge() ? "host" : "environment",
    key: client ? environmentKey(client.target) : "",
  };
}

function ownerTransport(client: EnvironmentClient | undefined): OwnerAccessTransport | undefined {
  if (!client) return undefined;
  return {
    read: (path, signal) => client.api.post(path, { json: {}, signal }).json(),
    async write(path, body) {
      await client.api.post(path, { json: body });
    },
  };
}

/** Local owner APIs are authenticated by the same-origin transport (ADR-0014). */
export function useOwnerDevices() {
  const client = useLocalClient();
  const scope = useOwnerScope(client);
  return useQuery(ownerDevicesQueryOptions(scope, ownerTransport(client)));
}

export function useOwnerDeviceAction() {
  const client = useLocalClient();
  return useSharedOwnerDeviceAction(useOwnerScope(client), ownerTransport(client));
}

export function useRefreshOwnerDevices() {
  return useSharedRefreshOwnerDevices(useOwnerScope(useLocalClient()));
}
