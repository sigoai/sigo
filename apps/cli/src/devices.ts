import { autocomplete, isCancel } from "@clack/prompts";
import type { PendingApproval, TrustedDevice } from "@sigo/access/contract";
import { Access, MIN_DEVICE_PREFIX } from "@sigo/access/server";
import { PUSH_REGISTRATION_CASCADE } from "@sigo/notifications/server";
import stringWidth from "string-width";

import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";
import { confirmChange } from "./prompt.ts";

type Action = "approve" | "confirm" | "deny" | "restore" | "revoke";
const SHORT_ID = 12;

function day(at: number): string {
  return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 2) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function deviceRow(device: Omit<TrustedDevice, "online">, now: number): string[] {
  const via = device.addedVia === "ticket" ? "QR code added" : "Account sign-in";
  return [
    device.id.slice(0, SHORT_ID),
    device.name ?? "Unnamed device",
    device.kind ?? "device",
    device.addedAt === null ? via : `${via} · ${day(device.addedAt)}`,
    device.lastActiveAt === null ? "Never active" : `Last active ${ago(device.lastActiveAt, now)}`,
    device.confirmed ? "" : "New device, unconfirmed",
  ];
}

function pendingRow(request: PendingApproval, now: number): string[] {
  const minutes = Math.max(1, Math.ceil((request.expiresAt - now) / 60_000));
  return [
    request.deviceId.slice(0, SHORT_ID),
    request.name ?? "Unnamed device",
    request.kind ?? "device",
    `Verification code ${request.code}`,
    `expires in ${minutes} min`,
  ];
}

function table(rows: readonly string[][]): string[] {
  const widths: number[] = [];
  for (const row of rows)
    row.forEach((cell, index) => {
      widths[index] = Math.max(widths[index] ?? 0, stringWidth(cell));
    });
  return rows.map(
    (row) =>
      `  ${row
        .map((cell, index) => cell + " ".repeat((widths[index] ?? 0) - stringWidth(cell)))
        .join("  ")
        .trimEnd()}`,
  );
}

export async function listDevices(context: CliContext): Promise<void> {
  const access = new Access(context.stateDirectory);
  try {
    const now = Date.now();
    const policy = access.policy();
    const pending = access.pendingApprovals();
    const devices = access.listDevices().map(({ online: _online, ...device }) => device);
    const revoked = access.revokedDevices();
    const lines = [
      `New-device approval: ${policy === "approve" ? "on" : "off"} (sigo devices approval on|off)`,
    ];
    if (pending.length)
      lines.push(
        `Waiting for approval (${pending.length}); approve only if the verification code matches the device:`,
        ...table(pending.map((request) => pendingRow(request, now))),
      );
    if (devices.length)
      lines.push(
        `Devices that can access this computer (${devices.length}):`,
        ...table(devices.map((device) => deviceRow(device, now))),
      );
    else
      lines.push(
        "No devices can access this computer yet. Devices signed in to the same account will appear here after opening this computer.",
      );
    if (revoked.length)
      lines.push(
        `Revoked or denied (${revoked.length}); your account cannot authorize them again. Run sigo devices restore <device> to undo:`,
        ...revoked.map(
          ({ id, revokedAt }) => `  ${id.slice(0, SHORT_ID)}  Revoked ${day(revokedAt)}`,
        ),
      );
    await context.output.result(
      { type: "devices", policy, devices, pending, revoked },
      lines.join("\n"),
      true,
    );
  } finally {
    access.close();
  }
}

export async function changePolicy(
  context: CliContext,
  { yes }: { yes: boolean },
  setting: "on" | "off",
): Promise<void> {
  const policy = setting === "on" ? "approve" : "trust";
  if (policy === "trust")
    await confirmChange(
      yes,
      "Allow new devices to connect without approval?",
      "sigo devices approval off",
    );
  const access = new Access(context.stateDirectory);
  try {
    access.setLocalPolicy(policy);
    await context.output.result(
      { type: "device_policy", policy },
      policy === "approve"
        ? "New-device approval enabled: new devices signed in to your account must match a verification code and be approved before connecting."
        : 'New-device approval disabled: new devices signed in to your account can connect directly, and this computer will show a "New device connected" notice.',
    );
  } finally {
    access.close();
  }
}

function candidates(access: Access, action: Action): { id: string; name?: string | null }[] {
  if (action === "restore") return access.revokedDevices();
  if (action === "approve" || action === "deny")
    return access.pendingApprovals().map(({ deviceId, name }) => ({ id: deviceId, name }));
  return access.listDevices();
}

async function selectDevice(access: Access, action: Action): Promise<string> {
  const next = `sigo devices ${action} --help`;
  if (!process.stdin.isTTY || !process.stderr.isTTY)
    throw new CliFailure("usage", "Specify a device ID or unique prefix.", next);
  const options = candidates(access, action).map(({ id, name }) => ({
    value: id,
    label: name ? `${name} (${id.slice(0, SHORT_ID)})` : id,
  }));
  if (!options.length)
    throw new CliFailure("failed", "There are no devices to select.", "sigo devices list");
  const selection = await autocomplete({
    message: "Select a device",
    options,
    output: process.stderr,
  });
  if (isCancel(selection)) throw new CliFailure("failed", "No device selected.", next);
  return selection;
}

function findTarget(
  access: Access,
  action: Action,
  target: string,
): { id: string; name?: string | null } {
  const [match, label] =
    action === "restore"
      ? ([access.findRevokedDevice(target), "revoked device"] as const)
      : action === "approve" || action === "deny"
        ? ([access.findLocalApproval(target), "pending device"] as const)
        : ([access.findLocalDevice(target), "device"] as const);

  if (match === "ambiguous") {
    const matches = candidates(access, action)
      .filter(({ id }) => id.startsWith(target.toLowerCase()))
      .map(({ id, name }) => `${name ?? "Unnamed device"} (${id})`);
    throw new CliFailure(
      "usage",
      `Multiple ${label}s start with ${target}. Enter more characters.\n${matches.join("\n")}`,
      "sigo devices list",
    );
  }
  if (match === "not_found")
    throw new CliFailure(
      "failed",
      `No ${label} matching ${target} (enter at least ${MIN_DEVICE_PREFIX} characters).`,
      "sigo devices list",
    );
  if ("request" in match) return { id: match.request.deviceId, name: match.request.name };
  if ("device" in match) return match.device;
  return match;
}

function applyChange(access: Access, action: Action, id: string, name: string): string {
  switch (action) {
    case "restore":
      if (!access.restoreLocalDevice(id)) break;
      return `Restored ${id.slice(0, SHORT_ID)}: it can sign in to your account to open this computer again${access.policy() === "approve" ? ", after matching the verification code and being approved" : ""}.`;
    case "approve":
      if (!access.approveLocal(id))
        throw new CliFailure(
          "failed",
          `Request from ${name} has expired. Ask the device to request access again and verify the new code.`,
          "sigo devices list",
        );
      return `Approved ${name}: it can now access this computer.`;
    case "deny":
      access.denyLocal(id);
      return `Denied ${name}: it cannot access this computer, and your account cannot authorize it again.`;
    case "confirm":
      if (!access.confirmLocalDevice(id)) break;
      return `Confirmed ${name} as your device.`;
    case "revoke":
      if (!access.revokeLocalDevice(id)) break;
      return `Revoked ${name}: its active sessions on this computer were terminated, and your account cannot authorize it again (run sigo devices restore ${id.slice(0, SHORT_ID)} to undo).`;
  }
  throw new CliFailure(
    "failed",
    `The device ${name} is no longer available for this operation.`,
    "sigo devices list",
  );
}

export async function changeDevice(
  context: CliContext,
  action: Action,
  target: string | undefined,
  yes: boolean,
): Promise<void> {
  const access = new Access(context.stateDirectory, undefined, [PUSH_REGISTRATION_CASCADE]);
  try {
    const { id, name = null } = findTarget(
      access,
      action,
      target ?? (await selectDevice(access, action)),
    );
    const label = name ?? "Unnamed device";
    if (action === "revoke" || action === "deny")
      await confirmChange(
        yes,
        `Prevent ${label} from accessing this computer?`,
        `sigo devices ${action} ${id}`,
      );
    const message = applyChange(access, action, id, label);
    await context.output.result({ type: "device_action", action, deviceId: id }, message);
  } finally {
    access.close();
  }
}
