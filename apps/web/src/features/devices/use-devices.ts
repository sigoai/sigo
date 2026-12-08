import { trustedDevicesSchema, type AccessPolicy } from "@sigo/access/contract";
import { trustedAccessQueryOptions, useAccessMutation } from "@sigo/access/headless";
import { useQuery } from "@tanstack/react-query";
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
  return useQuery(
    trustedAccessQueryOptions(
      { kind: "environment", key: environmentKey(client.target) },
      "notices",
      (signal) => readNewDevices(client, signal),
      NOTICE_REFRESH_MS,
      enabled,
    ),
  );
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
  const computer = useWorkbench().client;
  const scope = { kind: "environment", key: environmentKey(computer.target) } as const;
  const confirm = useAccessMutation(scope, (id: string) => act(computer, "confirm", id));
  const revoke = useAccessMutation(scope, (id: string) => act(computer, "revoke", id));
  const approve = useAccessMutation(scope, (id: string) => act(computer, "approve", id));
  const deny = useAccessMutation(scope, (id: string) => act(computer, "deny", id));
  const policy = useAccessMutation(scope, (policy: AccessPolicy) => changePolicy(computer, policy));
  return { confirm, revoke, approve, deny, policy };
}
