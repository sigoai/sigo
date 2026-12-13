import type {
  AccessPolicy,
  OwnerDeviceCommand,
  OwnerDeviceResult,
  OwnerDevices,
  PendingApproval,
} from "../contract.ts";

/** Local owner device administration over the Environment's own state directory (`sigo devices`). */
export interface OwnerDeviceAccess {
  ownerDevices(): OwnerDevices;
  policy(): AccessPolicy;
  setLocalPolicy(policy: AccessPolicy): void;
  approveLocal(deviceId: string, expected?: Pick<PendingApproval, "code" | "expiresAt">): boolean;
  confirmLocalDevice(deviceId: string): boolean;
  denyLocal(deviceId: string): boolean;
  restoreLocalDevice(deviceId: string): boolean;
  revokeKnownLocalDevice(deviceId: string): boolean;
}

export function runOwnerDeviceCommand(
  access: OwnerDeviceAccess,
  command: OwnerDeviceCommand,
): OwnerDeviceResult {
  switch (command.action) {
    case "list":
      return { kind: "devices", state: access.ownerDevices() };
    case "policy":
      access.setLocalPolicy(command.policy);
      return { kind: "applied", policy: command.policy };
    case "approve":
      return ownerDeviceResult(access, access.approveLocal(command.deviceId, command.approval));
    case "confirm":
      return ownerDeviceResult(access, access.confirmLocalDevice(command.deviceId));
    case "deny":
      return ownerDeviceResult(access, access.denyLocal(command.deviceId));
    case "restore":
      return ownerDeviceResult(access, access.restoreLocalDevice(command.deviceId));
    case "revoke":
      return ownerDeviceResult(access, access.revokeKnownLocalDevice(command.deviceId));
  }
}

function ownerDeviceResult(access: OwnerDeviceAccess, applied: boolean): OwnerDeviceResult {
  return applied ? { kind: "applied", policy: access.policy() } : { kind: "missing" };
}
