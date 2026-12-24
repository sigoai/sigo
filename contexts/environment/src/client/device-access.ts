import type {
  AccessPolicy,
  ApprovalStatus,
  PendingApproval,
  TrustedDevices,
} from "@sigo/access/contract";
import { DeviceAccessService, type DaemonRpcClient } from "@sigo/daemon-protocol";

import { mapApprovalState, mapPendingApproval, mapTrustedDevice } from "./proto-access-mappers.ts";

// Client for `DeviceAccessService`: what a Trusted device may do on a computer. The Local owner uses
// `owner-access.ts`. Failures keep their `DaemonRpcError` status and domain code.

/** Longest wait for an Access answer. */
export const ACCESS_DEADLINE_MS = 15_000;

function callOptions(signal: AbortSignal | undefined) {
  return { deadlineMs: ACCESS_DEADLINE_MS, ...(signal && { signal }) };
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

/**
 * Answer another device's approval request. An approval names the verification code that the user compared, so the
 * computer refuses it when the device has asked again since.
 */
export async function decideDeviceApproval(
  rpc: DaemonRpcClient,
  { deviceId, code, expiresAt }: Pick<PendingApproval, "code" | "deviceId" | "expiresAt">,
  decision: "approve" | "deny",
  signal?: AbortSignal,
): Promise<void> {
  const { approveDevice, denyDevice } = DeviceAccessService.method;
  if (decision === "approve")
    await rpc.unary(approveDevice, { deviceId, code, expiresAtMs: expiresAt }, callOptions(signal));
  else await rpc.unary(denyDevice, { deviceId }, callOptions(signal));
}

/** Confirm that a device trusted through the Account belongs to the user. */
export async function confirmTrustedDevice(
  rpc: DaemonRpcClient,
  deviceId: string,
  signal?: AbortSignal,
): Promise<void> {
  await rpc.unary(DeviceAccessService.method.confirmDevice, { deviceId }, callOptions(signal));
}

/** End another device's access to this computer. */
export async function revokeTrustedDevice(
  rpc: DaemonRpcClient,
  deviceId: string,
  signal?: AbortSignal,
): Promise<void> {
  await rpc.unary(DeviceAccessService.method.revokeDevice, { deviceId }, callOptions(signal));
}

/** Choose whether new devices on the Account need approval. */
export async function setAccessPolicy(
  rpc: DaemonRpcClient,
  policy: AccessPolicy,
  signal?: AbortSignal,
): Promise<void> {
  await rpc.unary(DeviceAccessService.method.setPolicy, { policy }, callOptions(signal));
}

/** Read how this device's own approval request stands. */
export async function getApprovalStatus(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<ApprovalStatus> {
  const { getApprovalStatus: method } = DeviceAccessService.method;
  const { state, expiresAtMs } = await rpc.unary(method, {}, callOptions(signal));
  return mapApprovalState(state, expiresAtMs);
}

/** End this device's access, or withdraw its approval request. */
export async function logOutDevice(rpc: DaemonRpcClient, signal?: AbortSignal): Promise<void> {
  await rpc.unary(DeviceAccessService.method.logout, {}, callOptions(signal));
}
