import { autocomplete, isCancel } from "@clack/prompts";
import {
  matchDevicePrefix,
  MIN_DEVICE_PREFIX,
  type OwnerDeviceAction,
  type OwnerDeviceCommand,
  type OwnerDevices,
  type PendingApproval,
  type TrustedDevice,
} from "@sigo/access/contract";

import { readRemoteDevices, requireLocalDeviceComputer } from "./computers.ts";
import type { CliContext } from "./context.ts";
import { runOwnerDeviceCommand } from "./device-authority.ts";
import { CliFailure } from "./output.ts";
import { confirmChange } from "./prompt.ts";
import { referenceControlCharacters } from "./reference-grammar.ts";
import { table } from "./table.ts";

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

function deviceName(name: string | null | undefined): string {
  return name?.replaceAll(referenceControlCharacters, " ") ?? "Unnamed device";
}

function deviceRow(device: Omit<TrustedDevice, "online">, now: number): string[] {
  const via = device.addedVia === "ticket" ? "QR code added" : "Account sign-in";
  return [
    device.id.slice(0, SHORT_ID),
    deviceName(device.name),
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
    deviceName(request.name),
    request.kind ?? "device",
    `Verification code ${request.code}`,
    `expires in ${minutes} min`,
  ];
}

async function deviceState(context: CliContext): Promise<OwnerDevices> {
  const reply = await runOwnerDeviceCommand(context, { action: "list" });
  if (reply.kind !== "devices")
    throw new Error("The Computer service returned an unexpected device listing.");
  return reply.state;
}

export async function listDevices(
  context: CliContext,
  { computer }: { computer: string | undefined },
): Promise<void> {
  const remote = await readRemoteDevices(context, computer);
  const {
    policy,
    approvals: pending,
    devices: trusted,
    revoked,
  } = remote ? { ...remote, revoked: [] } : await deviceState(context);
  const devices = trusted.map(({ online: _online, ...device }) => device);
  const now = Date.now();
  const lines = [
    `New-device approval: ${policy === "approve" ? "on" : "off"} (sigo device approval on|off)`,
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
      `Revoked or denied (${revoked.length}); your account cannot authorize them again. Run sigo device restore <device> to undo:`,
      ...revoked.map(
        ({ id, revokedAt }) => `  ${id.slice(0, SHORT_ID)}  Revoked ${day(revokedAt)}`,
      ),
    );
  await context.output.result(
    { type: "devices", policy, devices, pending, revoked },
    lines.join("\n"),
    true,
  );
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
      "sigo device approval off",
    );
  const reply = await runOwnerDeviceCommand(context, { action: "policy", policy });
  if (reply.kind !== "applied")
    throw new Error("The Computer service did not apply the device policy.");
  await context.output.result(
    { type: "device_policy", policy },
    policy === "approve"
      ? "New-device approval enabled: new devices signed in to your account must match a verification code and be approved before connecting."
      : 'New-device approval disabled: new devices signed in to your account can connect directly, and this computer will show a "New device connected" notice.',
  );
}

function candidates(
  state: OwnerDevices,
  action: OwnerDeviceAction,
): { id: string; name?: string | null }[] {
  if (action === "restore") return state.revoked;
  if (action === "approve" || action === "deny")
    return state.approvals.map(({ deviceId, name }) => ({ id: deviceId, name }));
  return state.devices;
}

async function selectDevice(state: OwnerDevices, action: OwnerDeviceAction): Promise<string> {
  const next = `sigo device ${action} --help`;
  if (!process.stdin.isTTY || !process.stderr.isTTY)
    throw new CliFailure("usage", "Specify a device ID or unique prefix.", next);
  const options = candidates(state, action).map(({ id, name }) => ({
    value: id,
    label: name ? `${deviceName(name)} (${id.slice(0, SHORT_ID)})` : id,
  }));
  if (!options.length)
    throw new CliFailure("failed", "There are no devices to select.", "sigo device list");
  const selection = await autocomplete({
    message: "Select a device",
    options,
    output: process.stderr,
  });
  if (isCancel(selection)) throw new CliFailure("failed", "No device selected.", next);
  return selection;
}

type ApprovalSnapshot = Pick<PendingApproval, "code" | "expiresAt">;
type DeviceTarget = { id: string; name?: string | null; approval?: ApprovalSnapshot };

function findTarget(state: OwnerDevices, action: OwnerDeviceAction, target: string): DeviceTarget {
  const approval = action === "approve" || action === "deny";
  const label = action === "restore" ? "revoked device" : approval ? "pending device" : "device";
  const entries = approval
    ? state.approvals.map(({ deviceId: id, name, code, expiresAt }) => ({
        id,
        name,
        approval: { code, expiresAt },
      }))
    : candidates(state, action);
  const match = matchDevicePrefix<DeviceTarget>(entries, target, (entry) => entry.id);
  if (match === "ambiguous") {
    const matches = candidates(state, action)
      .filter(({ id }) => id.startsWith(target.toLowerCase()))
      .map(({ id, name }) => `${deviceName(name)} (${id})`);
    throw new CliFailure(
      "usage",
      `Multiple ${label}s start with ${target}. Enter more characters.\n${matches.join("\n")}`,
      "sigo device list",
    );
  }
  if (match === "not_found")
    throw new CliFailure(
      "failed",
      `No ${label} matching ${target} (enter at least ${MIN_DEVICE_PREFIX} characters).`,
      "sigo device list",
    );
  return match.match;
}

async function applyChange(
  context: CliContext,
  action: OwnerDeviceAction,
  id: string,
  name: string,
  approval: ApprovalSnapshot | undefined,
): Promise<string> {
  let command: OwnerDeviceCommand;
  if (action === "approve") {
    if (!approval) throw new Error("Missing device approval snapshot.");
    command = { action, deviceId: id, approval };
  } else command = { action, deviceId: id };

  const reply = await runOwnerDeviceCommand(context, command);
  if (reply.kind !== "applied") {
    throw new CliFailure(
      "failed",
      action === "approve"
        ? `Request from ${name} has changed or expired. Ask the device to request access again and verify the new code.`
        : `The device ${name} is no longer available for this operation.`,
      "sigo device list",
    );
  }
  switch (action) {
    case "restore":
      return `Restored ${id.slice(0, SHORT_ID)}: it can sign in to your account to open this computer again${reply.policy === "approve" ? ", after matching the verification code and being approved" : ""}.`;
    case "approve":
      return `Approved ${name}: it can now access this computer.`;
    case "deny":
      return `Denied ${name}: it cannot access this computer, and your account cannot authorize it again.`;
    case "confirm":
      return `Confirmed ${name} as your device.`;
    case "revoke":
      return `Revoked ${name}: its active sessions on this computer were terminated, and your account cannot authorize it again (run sigo device restore ${id.slice(0, SHORT_ID)} to undo).`;
  }
}

export async function changeDevice(
  context: CliContext,
  action: OwnerDeviceAction,
  target: string | undefined,
  { yes, computer }: { yes: boolean; computer: string | undefined },
): Promise<void> {
  await requireLocalDeviceComputer(context, computer, action);
  const state = await deviceState(context);
  const {
    id,
    name = null,
    approval,
  } = findTarget(state, action, target ?? (await selectDevice(state, action)));
  const label = deviceName(name);
  const command = `sigo device ${action} ${id}`;
  if (action === "approve" && approval)
    await confirmChange(
      yes,
      `Does ${label} show verification code ${approval.code}? Approve access to this computer?`,
      command,
    );
  if (action === "revoke" || action === "deny")
    await confirmChange(yes, `Prevent ${label} from accessing this computer?`, command);
  const message = await applyChange(context, action, id, label, approval);
  await context.output.result({ type: "device_action", action, deviceId: id }, message);
}
