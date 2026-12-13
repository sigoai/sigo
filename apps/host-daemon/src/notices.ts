import type { DeviceKind, PendingApproval } from "@sigo/access/contract";
import type { NewDevice } from "@sigo/access/server";

const KIND_LABELS: Record<DeviceKind, string> = {
  phone: "phone",
  tablet: "tablet",
  computer: "computer",
  browser: "browser",
};
const SHORT_ID = 12;
function kindLabel(kind: DeviceKind | null) {
  return kind ? KIND_LABELS[kind] : "device";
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

export function unlinkedNotice(service: string, trustedDevices: number): string {
  const deviceCount = `${trustedDevices} trusted ${trustedDevices === 1 ? "device" : "devices"}`;
  return [
    `Account unlinked: this computer is no longer linked to an account on ${service}, and the account will no longer issue access grants.`,
    `${deviceCount} can still access this computer; revoke them in the device list if no longer needed, or run sigo computer link to link a new account.`,
  ].join("\n");
}
