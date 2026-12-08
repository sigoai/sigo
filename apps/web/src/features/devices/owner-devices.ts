import { OWNER_ACCESS_PATHS, ownerDevicesSchema, type AccessPolicy } from "@sigo/access/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { requireLocalClient, useLocalClient } from "../environment/use-local-environment.ts";

// Local owner managing devices on this computer (ADR-0014): both Desktop and local browser go through
// Companion `/api/access/*` without device proof (transport already authenticates the Local owner).
// Reads and writes the same Access state as `sigo devices`.

/** How often to poll the device list: online state, last active time, new devices, and approval requests can only be learned via polling. */
const DEVICES_REFRESH_MS = 5_000;
const devicesKey = ["owner-devices"] as const;

async function readOwnerDevices(client: EnvironmentClient | undefined, signal: AbortSignal) {
  return ownerDevicesSchema.parse(
    await requireLocalClient(client)
      .api.post(OWNER_ACCESS_PATHS.devices, { json: {}, signal })
      .json(),
  );
}

/** Devices, approval requests, revoked devices, and "New-device approval" toggle for this computer; disabled without a local environment connection. */
export function useOwnerDevices() {
  const client = useLocalClient();
  return useQuery({
    queryKey: [...devicesKey, client?.target.environmentId],
    queryFn: ({ signal }) => readOwnerDevices(client, signal),
    enabled: Boolean(client),
    retry: false,
    refetchInterval: DEVICES_REFRESH_MS,
  });
}

/** Local owner device actions; `policy` is the "New-device approval" toggle. */
export type OwnerDeviceAction =
  | { action: "confirm" | "revoke" | "restore" | "approve" | "deny"; deviceId: string }
  | { action: "policy"; policy: AccessPolicy };

async function runOwnerAction(client: EnvironmentClient | undefined, request: OwnerDeviceAction) {
  const api = requireLocalClient(client).api;
  // Device or request no longer exists (e.g., request just expired) returns 404: ky throws and the page prompts to check the updated list.
  if (request.action === "policy")
    await api.post(OWNER_ACCESS_PATHS.policy, { json: { policy: request.policy } });
  else
    await api.post(OWNER_ACCESS_PATHS[request.action], {
      json: { deviceId: request.deviceId },
    });
}

/** "That's me", revoke, restore, approve, deny, and policy toggle: writes locally to the environment only; no automatic retry on unknown outcome. */
export function useOwnerDeviceAction() {
  const client = useLocalClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: OwnerDeviceAction) => runOwnerAction(client, request),
    onSettled: () => queryClient.invalidateQueries({ queryKey: devicesKey }),
  });
}

/** Immediately refreshes the device list (e.g., right after a phone redeems a QR code). */
export function useRefreshOwnerDevices(): () => void {
  const queryClient = useQueryClient();
  return () => void queryClient.invalidateQueries({ queryKey: devicesKey });
}
