import type { TrustedDevices } from "@sigo/access/contract";
import { DeviceAccessService, type DaemonRpcClient } from "@sigo/daemon-protocol";

import { mapPendingApproval, mapTrustedDevice } from "./proto-access-mappers.ts";

/** Longest wait for an Access answer. */
const DEADLINE_MS = 15_000;

function callOptions(signal: AbortSignal | undefined) {
  return { deadlineMs: DEADLINE_MS, ...(signal && { signal }) };
}

/** Read the trusted devices, AccessPolicy, and pending approvals, as a Trusted device. */
export async function listTrustedDevices(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<TrustedDevices> {
  const reply = await rpc.unary(DeviceAccessService.method.listDevices, {}, callOptions(signal));
  return {
    currentDeviceId: reply.currentDeviceId,
    devices: reply.devices.map(mapTrustedDevice),
    policy: reply.policy === "approve" ? "approve" : "trust",
    approvals: reply.approvals.map(mapPendingApproval),
  };
}

/** Answer another device's approval request. The user must have matched its verification code. */
export async function decideDeviceApproval(
  rpc: DaemonRpcClient,
  deviceId: string,
  decision: "approve" | "deny",
  signal?: AbortSignal,
): Promise<void> {
  const { approveDevice, denyDevice } = DeviceAccessService.method;
  if (decision === "approve") await rpc.unary(approveDevice, { deviceId }, callOptions(signal));
  else await rpc.unary(denyDevice, { deviceId }, callOptions(signal));
}
