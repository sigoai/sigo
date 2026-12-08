import { trustedDevicesSchema, type AccessPolicy } from "@sigo/access/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { HTTPError } from "ky";

import { loadDeviceKey } from "../environment/device-key.ts";
import { proveDevice } from "../environment/device-proof.ts";
import {
  environmentKey,
  leaseSession,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";

/** How often a Trusted device re-reads the device list to discover newly connected devices and approval requests. */
const NOTICE_REFRESH_MS = 5_000;

async function readNewDevices(client: EnvironmentClient, signal: AbortSignal) {
  const none = { devices: [], approvals: [] };
  const key = await loadDeviceKey(client.keyScope);
  if (!key) return none;
  try {
    const lease = leaseSession(client);
    const proof = await proveDevice(lease, "devices", key, signal);
    const { currentDeviceId, devices, approvals } = trustedDevicesSchema.parse(
      await lease.api.post("/api/devices", { json: proof, signal }).json(),
    );
    return {
      devices: devices.filter(({ id, confirmed }) => !confirmed && id !== currentDeviceId),
      approvals,
    };
  } catch (error) {
    // When the access session expires, the workbench handles reconnecting or prompting; simply hide notices here.
    if (error instanceof HTTPError && error.response.status === 401) return none;
    throw error;
  }
}

/**
 * Other devices auto-trusted via Account that have not yet been confirmed with "That's me", plus pending
 * approval requests; polled while this device is trusted (`enabled`).
 */
export function useNewDevices(enabled: boolean) {
  const { client } = useWorkbench();
  return useQuery({
    queryKey: ["new-devices", environmentKey(client.target)],
    queryFn: ({ signal }) => readNewDevices(client, signal),
    enabled,
    retry: false,
    refetchInterval: NOTICE_REFRESH_MS,
  });
}

async function act(
  client: EnvironmentClient,
  purpose: "confirm" | "revoke" | "approve" | "deny",
  deviceId: string,
) {
  const key = await loadDeviceKey(client.keyScope);
  if (!key) throw new Error("Missing device key.");
  const path = purpose === "approve" || purpose === "deny" ? "approvals" : "devices";
  const lease = leaseSession(client);
  await lease.api.post(`/api/${path}/${purpose}`, {
    json: { ...(await proveDevice(lease, purpose, key)), deviceId },
  });
}

async function changePolicy(client: EnvironmentClient, policy: AccessPolicy) {
  const key = await loadDeviceKey(client.keyScope);
  if (!key) throw new Error("Missing device key.");
  const lease = leaseSession(client);
  await lease.api.post("/api/policy", {
    json: { ...(await proveDevice(lease, "policy", key)), policy },
  });
}

/** "That's me", revoke, approve, deny, and the "New-device approval" toggle in device lists and notices. */
export function useDeviceActions() {
  const client = useQueryClient();
  const computer = useWorkbench().client;
  function refresh() {
    return Promise.all([
      client.invalidateQueries({ queryKey: ["environment", "devices"] }),
      client.invalidateQueries({ queryKey: ["new-devices"] }),
    ]);
  }
  const confirm = useMutation({
    mutationFn: (deviceId: string) => act(computer, "confirm", deviceId),
    onSettled: refresh,
  });
  const revoke = useMutation({
    mutationFn: (deviceId: string) => act(computer, "revoke", deviceId),
    onSettled: refresh,
  });
  const approve = useMutation({
    mutationFn: (deviceId: string) => act(computer, "approve", deviceId),
    onSettled: refresh,
  });
  const deny = useMutation({
    mutationFn: (deviceId: string) => act(computer, "deny", deviceId),
    onSettled: refresh,
  });
  const policy = useMutation({
    mutationFn: (policy: AccessPolicy) => changePolicy(computer, policy),
    onSettled: refresh,
  });
  return { confirm, revoke, approve, deny, policy };
}
