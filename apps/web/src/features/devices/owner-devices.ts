import {
  ownerDevicesQueryOptions,
  useOwnerDeviceAction as useSharedOwnerDeviceAction,
  useRefreshOwnerDevices as useSharedRefreshOwnerDevices,
  type AccessScope,
  type OwnerAccessPort,
} from "@sigo/access/headless";
import { applyOwnerAccessAction, listOwnerDevices } from "@sigo/environment/client";
import { useQuery } from "@tanstack/react-query";

import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";
import { useLocalClient } from "../environment/use-local-environment.ts";

function useOwnerScope(client: EnvironmentClient | undefined): AccessScope {
  return {
    kind: useDesktopBridge() ? "host" : "environment",
    key: client ? environmentKey(client.target) : "",
  };
}

function ownerPort(client: EnvironmentClient | undefined): OwnerAccessPort | undefined {
  return (
    client && {
      list: (signal) => listOwnerDevices(client.rpc, signal),
      apply: (action) => applyOwnerAccessAction(client.rpc, action),
    }
  );
}

/** Local owner APIs are authenticated by the same-origin transport (ADR-0014). */
export function useOwnerDevices() {
  const client = useLocalClient();
  const scope = useOwnerScope(client);
  return useQuery(ownerDevicesQueryOptions(scope, ownerPort(client)));
}

export function useOwnerDeviceAction() {
  const client = useLocalClient();
  return useSharedOwnerDeviceAction(useOwnerScope(client), ownerPort(client));
}

export function useRefreshOwnerDevices() {
  return useSharedRefreshOwnerDevices(useOwnerScope(useLocalClient()));
}
