import type {
  IssuedTicket,
  OwnerAccessAction,
  OwnerDevices,
  TicketStatus,
} from "@sigo/access/contract";
import { OwnerAccessService, type DaemonRpcClient } from "@sigo/daemon-protocol";

import { ACCESS_DEADLINE_MS } from "./device-access.ts";
import { mapPendingApproval, mapTicketState, mapTrustedDevice } from "./proto-access-mappers.ts";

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
      await rpc.unary(method.approveOwnerDevice, device, options);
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

/** Issue the AddDeviceTicket for an "Add phone" QR code. */
export async function issueAddDeviceTicket(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<IssuedTicket> {
  const reply = await rpc.unary(method.issueTicket, {}, callOptions(signal));
  const { ticket, expiresAtMs, environmentId, fingerprint, computer } = reply;
  return { ticket, expiresAt: expiresAtMs, environmentId, fingerprint, computer };
}

/** Read whether a phone has used the ticket. */
export async function getAddDeviceTicketStatus(
  rpc: DaemonRpcClient,
  ticket: string,
  signal?: AbortSignal,
): Promise<TicketStatus> {
  return mapTicketState(await rpc.unary(method.getTicketStatus, { ticket }, callOptions(signal)));
}

/** Make the ticket unusable. */
export async function cancelAddDeviceTicket(
  rpc: DaemonRpcClient,
  ticket: string,
  signal?: AbortSignal,
): Promise<void> {
  await rpc.unary(method.cancelTicket, { ticket }, callOptions(signal));
}
