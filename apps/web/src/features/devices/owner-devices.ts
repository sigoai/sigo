import {
  ownerDevicesQueryOptions,
  useOwnerDeviceAction as useSharedOwnerDeviceAction,
  useRefreshOwnerDevices as useSharedRefreshOwnerDevices,
  type AccessScope,
  type OwnerAccessPort,
} from "@sigo/access/headless";
import { applyOwnerAccessAction, listOwnerDevices } from "@sigo/environment/client";
import { useQuery } from "@tanstack/react-query";

import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";
import { useLocalClient } from "../environment/use-local-environment.ts";
import { useDesktopBridge } from "../host/use-host-bridge.ts";

function useOwnerScope(
  client: EnvironmentClient | undefined,
  desktopHost: DesktopHost | undefined,
): AccessScope {
  const legacyDesktop = useDesktopBridge();
  return {
    kind: desktopHost || legacyDesktop ? "host" : "environment",
    key: client ? environmentKey(client.target) : desktopHost ? "desktop-local" : "",
  };
}

function ownerPort(
  client: EnvironmentClient | undefined,
  desktopHost: DesktopHost | undefined,
): OwnerAccessPort | undefined {
  if (desktopHost) {
    const environmentId = client?.target.environmentId ?? "";
    return {
      list: () => desktopHost.listOwnerDevices(environmentId),
      apply: (action) => desktopHost.applyOwnerAccessAction(action, environmentId),
    };
  }
  return (
    client && {
      list: (signal) => listOwnerDevices(client.rpc, signal),
      apply: (action) => applyOwnerAccessAction(client.rpc, action),
    }
  );
}

/**
 * Local owner APIs:
 * - On NSH Desktop (`host: "desktop"`), routes through typed `OwnerAccessActionRequest` so every
 *   mutating action requires native confirmation (`ConfirmationBroker`) instead of the raw carrier.
 * - On browser/legacy host, authenticated by the same-origin Local owner transport (ADR-0014).
 */
export function useOwnerDevices() {
  const client = useLocalClient();
  const desktopHost = useDesktopHost();
  const scope = useOwnerScope(client, desktopHost);
  return useQuery(ownerDevicesQueryOptions(scope, ownerPort(client, desktopHost)));
}

export function useOwnerDeviceAction() {
  const client = useLocalClient();
  const desktopHost = useDesktopHost();
  return useSharedOwnerDeviceAction(
    useOwnerScope(client, desktopHost),
    ownerPort(client, desktopHost),
  );
}

export function useRefreshOwnerDevices() {
  const client = useLocalClient();
  const desktopHost = useDesktopHost();
  return useSharedRefreshOwnerDevices(useOwnerScope(client, desktopHost));
}
