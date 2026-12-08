import type { DeviceKind, PendingApproval, TrustedDevice } from "@sigo/access/contract";
import { Access, MIN_DEVICE_PREFIX, type NewDevice } from "@sigo/access/server";
import { PUSH_REGISTRATION_CASCADE } from "@sigo/notifications/server";

// `sigo devices`: inspect devices that can access this computer, confirm or revoke newly connected
// devices, approve or deny pending requests after matching verification codes, toggle new-device
// approval, and restore accidentally revoked or denied devices.

const KIND_LABELS: Record<DeviceKind, string> = {
  phone: "phone",
  tablet: "tablet",
  computer: "computer",
  browser: "browser",
};
const SHORT_ID = 12;
const USAGE =
  "Usage: sigo devices [confirm <device> | revoke <device> | restore <device> | approve <device> | deny <device> | approval on|off]";

function kindLabel(kind: DeviceKind | null) {
  return kind ? KIND_LABELS[kind] : "device";
}

function day(at: number) {
  return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function ago(at: number, now: number) {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 2) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function describe(device: Omit<TrustedDevice, "online">, now: number) {
  const via = device.addedVia === "ticket" ? "QR code added" : "Account sign-in";
  return [
    device.id.slice(0, SHORT_ID),
    device.name ?? "Unnamed device",
    kindLabel(device.kind),
    device.addedAt === null ? via : `${via} · ${day(device.addedAt)}`,
    device.lastActiveAt === null ? "Never active" : `Last active ${ago(device.lastActiveAt, now)}`,
    ...(device.confirmed ? [] : ["New device, unconfirmed"]),
  ].join("  ");
}

function describeRequest(request: PendingApproval, now: number) {
  const minutes = Math.max(1, Math.ceil((request.expiresAt - now) / 60_000));
  return [
    request.deviceId.slice(0, SHORT_ID),
    request.name ?? "Unnamed device",
    kindLabel(request.kind),
    `Verification code ${request.code}`,
    `expires in ${minutes} min`,
  ].join("  ");
}

/** Local daemon notice printed when a device requests access under new-device approval. */
export function approvalRequestNotice(request: PendingApproval): string {
  const short = request.deviceId.slice(0, SHORT_ID);
  const name = request.name ? `${request.name} (${kindLabel(request.kind)})` : "An unnamed device";
  return [
    `${name} is requesting access to this computer. Verification code: ${request.code} (valid for 10 min).`,
    `If the code matches the device, run sigo devices approve ${short}; otherwise run sigo devices deny ${short}.`,
  ].join("\n");
}

/** Local daemon notice printed when a new device first connects via the account. */
export function newDeviceNotice({ id, label }: NewDevice): string {
  const short = id.slice(0, SHORT_ID);
  const name = label ? `${label.name} (${kindLabel(label.kind)})` : "An unnamed device";
  return [
    `New device connected: ${name} just connected to this computer through your account.`,
    `If that's you, run sigo devices confirm ${short}; if not, run sigo devices revoke ${short} immediately.`,
  ].join("\n");
}

function list(access: Access): number {
  const now = Date.now();
  const policy = access.policy();
  console.log(
    `New-device approval: ${policy === "approve" ? "on" : "off"} (sigo devices approval on|off)`,
  );
  const requests = access.pendingApprovals();
  if (requests.length) {
    console.log(
      `Waiting for approval (${requests.length}); approve only if the verification code matches the device:`,
    );
    for (const request of requests) console.log(`  ${describeRequest(request, now)}`);
  }
  const devices = access.listDevices();
  if (devices.length === 0) {
    console.log(
      "No devices can access this computer yet. Devices signed in to the same account will appear here after opening this computer.",
    );
  } else {
    console.log(`Devices that can access this computer (${devices.length}):`);
    for (const device of devices) console.log(`  ${describe(device, now)}`);
  }
  const revoked = access.revokedDevices();
  if (revoked.length) {
    console.log(
      `Revoked or denied (${revoked.length}); your account cannot authorize them again. Run sigo devices restore <device> to undo:`,
    );
    for (const { id, revokedAt } of revoked)
      console.log(`  ${id.slice(0, SHORT_ID)}  Revoked ${day(revokedAt)}`);
  }
  return 0;
}

/** Restore a revoked or denied device so it can connect via the account again. */
function restore(access: Access, target: string): number {
  const match = access.findRevokedDevice(target);
  if (match === "ambiguous") {
    console.error(`Multiple revoked devices start with ${target}. Enter more characters.`);
    return 1;
  }
  if (match === "not_found") {
    console.error(
      `No revoked device matching ${target} (enter at least ${MIN_DEVICE_PREFIX} characters). Run sigo devices to list them.`,
    );
    return 1;
  }
  access.restoreLocalDevice(match.id);
  console.log(
    `Restored ${match.id.slice(0, SHORT_ID)}: it can sign in to your account to open this computer again${
      access.policy() === "approve"
        ? ", after matching the verification code and being approved"
        : ""
    }.`,
  );
  return 0;
}

function changePolicy(access: Access, value: string | undefined): number {
  if (value !== "on" && value !== "off") {
    console.error(USAGE);
    return 1;
  }
  access.setLocalPolicy(value === "on" ? "approve" : "trust");
  console.log(
    value === "on"
      ? "New-device approval enabled: new devices signed in to your account must match a verification code and be approved before connecting."
      : 'New-device approval disabled: new devices signed in to your account can connect directly, and this computer will show a "New device connected" notice.',
  );
  return 0;
}

function decide(access: Access, action: "approve" | "deny", target: string): number {
  const match = access.findLocalApproval(target);
  if (match === "ambiguous") {
    console.error(`Multiple pending requests start with ${target}. Enter more characters.`);
    return 1;
  }
  if (match === "not_found") {
    console.error(
      `No pending device matching ${target} (the request may have expired or already been handled; enter at least ${MIN_DEVICE_PREFIX} characters). Run sigo devices to list them.`,
    );
    return 1;
  }
  const { request } = match;
  const name = request.name ?? "Unnamed device";
  if (action === "approve") {
    if (!access.approveLocal(request.deviceId)) {
      console.error(
        `Request from ${name} has expired. Ask the device to request access again and verify the new code.`,
      );
      return 1;
    }
    console.log(`Approved ${name}: it can now access this computer.`);
    return 0;
  }
  access.denyLocal(request.deviceId);
  console.log(
    `Denied ${name}: it cannot access this computer, and your account cannot authorize it again.`,
  );
  return 0;
}

/** Execute `sigo devices ...` and return the process exit code. */
export function runDevicesCommand(stateDirectory: string, args: readonly string[]): number {
  const [action, target, ...rest] = args;
  const access = new Access(stateDirectory, undefined, [PUSH_REGISTRATION_CASCADE]);
  try {
    if (action === undefined) return list(access);
    if (action === "approval" && !rest.length) return changePolicy(access, target);
    if (action === "restore" && target !== undefined && !rest.length)
      return restore(access, target);
    if ((action === "approve" || action === "deny") && target !== undefined && !rest.length)
      return decide(access, action, target);
    if ((action !== "confirm" && action !== "revoke") || target === undefined || rest.length) {
      console.error(USAGE);
      return 1;
    }
    return confirmOrRevoke(access, action, target);
  } finally {
    access.close();
  }
}

function confirmOrRevoke(access: Access, action: "confirm" | "revoke", target: string): number {
  const match = access.findLocalDevice(target);
  if (match === "ambiguous") {
    console.error(`Multiple devices start with ${target}. Enter more characters.`);
    return 1;
  }
  if (match === "not_found") {
    console.error(
      `No device matching ${target} (enter at least ${MIN_DEVICE_PREFIX} characters). Run sigo devices to list them.`,
    );
    return 1;
  }
  const { device } = match;
  const name = device.name ?? "Unnamed device";
  if (action === "confirm") {
    access.confirmLocalDevice(device.id);
    console.log(`Confirmed ${name} as your device.`);
    return 0;
  }
  // Delete sessions, device record, and push registration in one transaction.
  access.revokeLocalDevice(device.id);
  console.log(
    `Revoked ${name}: its active sessions on this computer were terminated, and your account cannot authorize it again (run sigo devices restore to undo).`,
  );
  return 0;
}
