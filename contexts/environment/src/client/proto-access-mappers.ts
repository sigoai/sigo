import type {
  AddDeviceCodeStatus,
  ApprovalStatus,
  PendingApproval,
  TrustedDevice,
} from "@sigo/access/contract";
import {
  AddDeviceCodeState,
  ApprovalState,
  type AccountLinkLogin,
  type GetAddDeviceCodeStatusResponse,
  type LinkedAccountInfo,
  type PendingApproval as ProtoPendingApproval,
  type TrustedDevice as ProtoTrustedDevice,
} from "@sigo/daemon-protocol";

import { accountLinkStatusSchema, type AccountLinkStatus } from "../contract.ts";

const VALID_DEVICE_KINDS = new Set<string>(["phone", "tablet", "computer", "browser"]);

export function mapDeviceKind(value: string, present: boolean): TrustedDevice["kind"] {
  if (!present || !VALID_DEVICE_KINDS.has(value)) return null;
  if (value === "phone" || value === "tablet" || value === "computer" || value === "browser") {
    return value;
  }
  return null;
}

export function mapTrustedDevice(device: ProtoTrustedDevice): TrustedDevice {
  return {
    id: device.id,
    name: device.hasName ? device.name : null,
    kind: mapDeviceKind(device.kind, device.hasKind),
    addedVia: device.addedVia === "ticket" ? "ticket" : "account",
    addedAt: device.hasAddedAt ? device.addedAtMs : null,
    lastActiveAt: device.hasLastActiveAt ? device.lastActiveAtMs : null,
    online: device.online,
    confirmed: device.confirmed,
  };
}

export function mapPendingApproval(approval: ProtoPendingApproval): PendingApproval {
  return {
    deviceId: approval.deviceId,
    name: approval.hasName ? approval.name : null,
    kind: mapDeviceKind(approval.kind, approval.hasKind),
    code: approval.code,
    expiresAt: approval.expiresAtMs,
  };
}

export function mapApprovalState(state: ApprovalState, expiresAtMs: number): ApprovalStatus {
  switch (state) {
    case ApprovalState.PENDING:
      return { state: "pending", expiresAt: expiresAtMs };
    case ApprovalState.APPROVED:
      return { state: "approved" };
    case ApprovalState.DENIED:
      return { state: "denied" };
    case ApprovalState.REVOKED:
      return { state: "revoked" };
    default:
      return { state: "expired" };
  }
}

export function mapAddDeviceCodeState(status: GetAddDeviceCodeStatusResponse): AddDeviceCodeStatus {
  const { state, expiresAtMs, deviceName, hasDeviceName, deviceKind, hasDeviceKind } = status;
  switch (state) {
    case AddDeviceCodeState.WAITING:
      return { state: "waiting", expiresAt: expiresAtMs };
    case AddDeviceCodeState.REDEEMED:
      return {
        state: "redeemed",
        device: {
          name: hasDeviceName ? deviceName : null,
          kind: mapDeviceKind(deviceKind, hasDeviceKind),
        },
      };
    case AddDeviceCodeState.PENDING:
      if (!status.approval)
        throw new Error("Pending Add-device request is missing approval details.");
      return { state: "pending", approval: mapPendingApproval(status.approval) };
    case AddDeviceCodeState.DENIED:
      return { state: "denied" };
    case AddDeviceCodeState.CANCELLED:
      return { state: "cancelled" };
    case AddDeviceCodeState.REVOKED:
      return { state: "revoked" };
    default:
      return { state: "expired" };
  }
}

export function decodeProtoAccountLinkStatus(
  linked: LinkedAccountInfo | undefined,
  login: AccountLinkLogin | undefined,
): AccountLinkStatus {
  return accountLinkStatusSchema.parse({
    linked: linked
      ? {
          service: linked.service,
          accountId: linked.accountId,
          ...(linked.accountName ? { accountName: linked.accountName } : {}),
        }
      : null,
    login: login
      ? {
          state: login.state,
          service: login.service,
          userCode: login.userCode ?? null,
          verificationUri: login.verificationUri ?? null,
          expiresAt: login.expiresAtMs ?? null,
          ...(login.quota !== undefined ? { quota: login.quota } : {}),
          ...(login.reason !== undefined ? { reason: login.reason } : {}),
          ...(login.computer && {
            computer: {
              id: login.computer.id,
              name: login.computer.name,
              generation: login.computer.generation,
            },
          }),
        }
      : null,
  });
}
