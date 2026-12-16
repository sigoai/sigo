import type {
  ApprovalStatus,
  PendingApproval,
  TicketStatus,
  TrustedDevice,
} from "@sigo/access/contract";
import {
  ApprovalState,
  isDaemonRpcError,
  StatusCode,
  TicketState,
  type AccountLinkLogin,
  type LinkedAccountInfo,
  type PendingApproval as ProtoPendingApproval,
  type TrustedDevice as ProtoTrustedDevice,
} from "@sigo/daemon-protocol";

import { accountLinkStatusSchema, type AccountLinkStatus } from "../contract.ts";

export interface ProtoHttpReply {
  readonly status: number;
  readonly body: unknown;
}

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
    default:
      return { state: "expired" };
  }
}

export function mapTicketState(
  state: TicketState,
  expiresAtMs: number,
  deviceName: string,
  hasDeviceName: boolean,
  deviceKind: string,
  hasDeviceKind: boolean,
): TicketStatus {
  switch (state) {
    case TicketState.WAITING:
      return { state: "waiting", expiresAt: expiresAtMs };
    case TicketState.REDEEMED:
      return {
        state: "redeemed",
        device: {
          name: hasDeviceName ? deviceName : null,
          kind: mapDeviceKind(deviceKind, hasDeviceKind),
        },
      };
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
        }
      : null,
  });
}

/** Map a Protobuf `DaemonRpcError` from Access/Workbench RPCs to its HTTP status and error body. */
export function mapProtoAccessError(error: unknown): ProtoHttpReply {
  if (!isDaemonRpcError(error)) {
    throw error;
  }
  const code = error.domainCode;
  switch (error.status) {
    case StatusCode.INVALID_ARGUMENT:
      return { status: 400, body: { error: code || "invalid_request" } };
    case StatusCode.UNAUTHENTICATED:
      return { status: 401, body: { error: code || "session_required" } };
    case StatusCode.PERMISSION_DENIED:
      return { status: 403, body: { error: code || "permission_denied" } };
    case StatusCode.NOT_FOUND:
      return { status: 404, body: { error: code || "not_found" } };
    case StatusCode.FAILED_PRECONDITION:
      return { status: 409, body: { error: code || "conflict" } };
    case StatusCode.UNAVAILABLE:
      return { status: 503, body: { error: code || "service_unavailable" } };
    case StatusCode.DEADLINE_EXCEEDED:
      return { status: 504, body: { error: code || "timeout" } };
    default:
      return { status: 500, body: { error: code || "rpc_error" } };
  }
}
