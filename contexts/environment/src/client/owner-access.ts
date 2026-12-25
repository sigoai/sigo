import type {
  AddDeviceCodeStatus,
  IssuedAddDeviceCode,
  OwnerAccessAction,
  OwnerDevices,
} from "@sigo/access/contract";
import { OwnerAccessService, type DaemonRpcClient } from "@sigo/daemon-protocol";

import { ACCESS_DEADLINE_MS } from "./device-access.ts";
import {
  mapAddDeviceCodeState,
  mapPendingApproval,
  mapTrustedDevice,
} from "./proto-access-mappers.ts";
import { EnvironmentUpdateRequired } from "./protocol-session.ts";

// Client for `OwnerAccessService`: device management for the Local owner (ADR-0014). Trusted devices
// get `owner_only` and use `device-access.ts`.

const { method } = OwnerAccessService;

function callOptions(signal: AbortSignal | undefined) {
  return { deadlineMs: ACCESS_DEADLINE_MS, ...(signal && { signal }) };
}

/** Read every device of this computer, including the revoked ones. */
export async function listOwnerDevices(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<OwnerDevices> {
  const reply = await rpc.unary(method.listOwnerDevices, {}, callOptions(signal));
  return {
    policy: reply.policy === "approve" ? "approve" : "trust",
    approvals: reply.approvals.map(mapPendingApproval),
    devices: reply.devices.map(mapTrustedDevice),
    revoked: reply.revoked.map(({ id, revokedAtMs }) => ({ id, revokedAt: revokedAtMs })),
  };
}

/** Apply one action on a device, an approval request, or the AccessPolicy. */
export async function applyOwnerAccessAction(
  rpc: DaemonRpcClient,
  input: OwnerAccessAction,
  signal?: AbortSignal,
): Promise<void> {
  const options = callOptions(signal);
  if (input.action === "policy") {
    await rpc.unary(method.setOwnerPolicy, { policy: input.policy }, options);
    return;
  }
  const device = { deviceId: input.deviceId };
  switch (input.action) {
    case "approve":
      await rpc.unary(
        method.approveOwnerDevice,
        input.approval
          ? {
              ...device,
              expectedCode: input.approval.code,
              hasExpectedApproval: true,
              expectedExpiresAtMs: input.approval.expiresAt,
            }
          : device,
        options,
      );
      break;
    case "deny":
      await rpc.unary(method.denyOwnerDevice, device, options);
      break;
    case "confirm":
      await rpc.unary(method.confirmOwnerDevice, device, options);
      break;
    case "revoke":
      await rpc.unary(method.revokeOwnerDevice, device, options);
      break;
    case "restore":
      await rpc.unary(method.restoreOwnerDevice, device, options);
      break;
  }
}

/** Issue the Add-device code for an "Add phone" QR code. */
export async function issueAddDeviceCode(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<IssuedAddDeviceCode> {
  const reply = await rpc.unary(method.issueAddDeviceCode, {}, callOptions(signal));
  const { code, expiresAtMs, environmentId, fingerprint, environmentName } = reply;
  if (!reply.policyEnforced) {
    await cancelAddDeviceCode(rpc, code, signal).catch(() => undefined);
    throw new EnvironmentUpdateRequired("update_daemon");
  }
  return { code, expiresAt: expiresAtMs, environmentId, fingerprint, environmentName };
}

/** Read whether a phone has used the Add-device code. */
export async function getAddDeviceCodeStatus(
  rpc: DaemonRpcClient,
  code: string,
  signal?: AbortSignal,
): Promise<AddDeviceCodeStatus> {
  return mapAddDeviceCodeState(
    await rpc.unary(method.getAddDeviceCodeStatus, { code }, callOptions(signal)),
  );
}

/** Make the Add-device code unusable. */
export async function cancelAddDeviceCode(
  rpc: DaemonRpcClient,
  code: string,
  signal?: AbortSignal,
): Promise<void> {
  await rpc.unary(method.cancelAddDeviceCode, { code }, callOptions(signal));
}
