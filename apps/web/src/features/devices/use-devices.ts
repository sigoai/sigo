import type { AccessPolicy, PendingApproval } from "@sigo/access/contract";
import { trustedAccessQueryOptions, useAccessMutation } from "@sigo/access/headless";
import { isDaemonRpcError, StatusCode, type DaemonRpcClient } from "@sigo/daemon-protocol";
import {
  confirmTrustedDevice,
  listTrustedDevices,
  revokeTrustedDevice,
  setAccessPolicy,
} from "@sigo/environment/client";
import { useQuery } from "@tanstack/react-query";

import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { decideApproval } from "./decide-approval.ts";

/** How often a Trusted device re-reads the device list to discover newly connected devices and approval requests. */
const NOTICE_REFRESH_MS = 5_000;
const MAX_NOTICE_REFRESH_MS = 30_000;

/** The more computers are read at once, the less often each one is asked. */
export function noticeRefreshMs(computers: number): number {
  return Math.min(NOTICE_REFRESH_MS * Math.max(1, computers), MAX_NOTICE_REFRESH_MS);
}

async function readNewDevices(rpc: DaemonRpcClient, signal: AbortSignal) {
  const none = { devices: [], trusted: [], approvals: [], answered: false };
  try {
    const { currentDeviceId, devices, approvals } = await listTrustedDevices(rpc, signal);
    return {
      devices: devices.filter(({ id, confirmed }) => !confirmed && id !== currentDeviceId),
      trusted: devices.map(({ id }) => id),
      approvals,
      answered: true,
    };
  } catch (error) {
    // When the access session expires, the workbench handles reconnecting or prompting; simply hide notices here.
    if (isDaemonRpcError(error) && error.status === StatusCode.UNAUTHENTICATED) return none;
    throw error;
  }
}

/** One computer's new devices and pending approval requests, read through `rpc`. */
export function newDevicesQuery(
  client: EnvironmentClient,
  rpc: DaemonRpcClient,
  enabled: boolean,
  refreshMs: number = NOTICE_REFRESH_MS,
) {
  return trustedAccessQueryOptions(
    { kind: "environment", key: environmentKey(client.target) },
    "notices",
    (signal) => readNewDevices(rpc, signal),
    refreshMs,
    enabled,
  );
}

/**
 * Other devices auto-trusted via Account that have not yet been confirmed with "That's me", plus pending
 * approval requests; polled while this device is trusted (`enabled`).
 */
export function useNewDevices(enabled: boolean) {
  const { client } = useEnvironmentContext();
  return useQuery(newDevicesQuery(client, client.rpc, enabled));
}

/** "That's me", revoke, approve, deny, and the "New-device approval" toggle in device lists and notices. */
export function useDeviceActions() {
  const { rpc, target } = useEnvironmentContext().client;
  const scope = { kind: "environment", key: environmentKey(target) } as const;
  const confirm = useAccessMutation(scope, (id: string) => confirmTrustedDevice(rpc, id));
  const revoke = useAccessMutation(scope, (id: string) => revokeTrustedDevice(rpc, id));
  const approve = useAccessMutation(scope, (asked: PendingApproval) =>
    decideApproval(rpc, asked, "approve"),
  );
  const deny = useAccessMutation(scope, (asked: PendingApproval) =>
    decideApproval(rpc, asked, "deny"),
  );
  const policy = useAccessMutation(scope, (next: AccessPolicy) => setAccessPolicy(rpc, next));
  return { confirm, revoke, approve, deny, policy };
}
