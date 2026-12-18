import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";

import { MOBILE_BUNDLE_ID } from "./dev-mobile-config.ts";
import { parseDeviceClaimStatus, type DeviceClaimStatus } from "./dev-mobile-device-claim.ts";
import type { MobileTarget } from "./dev-mobile-targets.ts";

export type { DeviceClaimStatus } from "./dev-mobile-device-claim.ts";

// Owns the outer directory lock, agent-device device claim/session lifecycle, session naming,
// and local ownership metadata for `pnpm dev:mobile`. All side effects go through an injectable
// ProcessRunner so ordering, ownership verification, cleanup, and the physical-iPhone guard are
// unit-testable without a real device or agent-device daemon.

export const DEV_MOBILE_SESSION_PREFIX = "sigo-dev";
export const DEV_MOBILE_LOCK_SCRIPT = "tooling/accept/device-lock.sh";

export interface ProcessResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface ProcessRunOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
}

export interface ProcessRunner {
  run(command: string, args: readonly string[], options?: ProcessRunOptions): ProcessResult;
}

export const nodeProcessRunner: ProcessRunner = {
  run(command, args, options = {}) {
    const result = spawnSync(command, args, {
      encoding: "utf8",
      env: options.env ?? process.env,
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (result.error) {
      return {
        status: 1,
        stdout: typeof result.stdout === "string" ? result.stdout : "",
        stderr: result.error.message,
      };
    }
    return {
      status: result.status ?? 1,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  },
};

export class DevMobileOwnershipError extends Error {}
export class DevMobileAgentDeviceError extends Error {}

export interface DevMobileSessionIdentity {
  readonly session: string;
  readonly checkoutRealpath: string;
  readonly checkoutHash: string;
  readonly platformToken: "ios" | "and";
  readonly deviceHash: string;
  readonly ownerLabel: string;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function resolveCheckoutRealpath(checkoutRoot: string): string {
  return realpathSync(checkoutRoot);
}

/** Build the deterministic agent-device session name and lock owner label for a checkout/target. */
export function createDevMobileSessionIdentity(options: {
  checkoutRoot: string;
  platform: "ios" | "android";
  targetId: string;
  realpath?: (path: string) => string;
}): DevMobileSessionIdentity {
  const checkoutRealpath = (options.realpath ?? resolveCheckoutRealpath)(options.checkoutRoot);
  const checkoutHash = sha256Hex(checkoutRealpath).slice(0, 8);
  const platformToken = options.platform === "ios" ? "ios" : "and";
  const deviceHash = sha256Hex(`${options.platform}:${options.targetId}`).slice(0, 6);
  const session = `${DEV_MOBILE_SESSION_PREFIX}-${checkoutHash}-${platformToken}-${deviceHash}`;
  if (session.length > 30) {
    throw new DevMobileOwnershipError(`dev:mobile session name exceeds 30 characters: ${session}`);
  }
  return {
    session,
    checkoutRealpath,
    checkoutHash,
    platformToken,
    deviceHash,
    ownerLabel: `dev-mobile:${checkoutHash}:${session}`,
  };
}

/** Physical iPhones keep the devicectl path until app-less agent-device open is validated. */
export function isPhysicalIosTarget(target: MobileTarget): boolean {
  return target.platform === "ios" && target.kind === "physical";
}

export function shouldUseAgentDeviceSession(target: MobileTarget): boolean {
  return !isPhysicalIosTarget(target);
}

function deviceSelectorArgs(target: MobileTarget): string[] {
  return target.platform === "ios" ? ["--udid", target.id] : ["--serial", target.id];
}

/** App-less `open` creates the session and takes the inner agent-device device claim. */
export function buildClaimOpenArgs(options: { target: MobileTarget; session: string }): string[] {
  return [
    "open",
    "--platform",
    options.target.platform,
    ...deviceSelectorArgs(options.target),
    "--session",
    options.session,
  ];
}

/** Launch the app inside the already-claimed session, forwarding Metro settings. */
export function buildLaunchOpenArgs(options: {
  target: MobileTarget;
  session: string;
  metroHost?: string;
  metroPort: number;
}): string[] {
  return [
    "open",
    MOBILE_BUNDLE_ID,
    "--platform",
    options.target.platform,
    ...deviceSelectorArgs(options.target),
    "--relaunch",
    "--metro-port",
    String(options.metroPort),
    ...(options.metroHost !== undefined && options.metroHost.length > 0
      ? ["--metro-host", options.metroHost]
      : []),
    ...(options.target.platform === "android" ? ["--no-test-ime"] : []),
    "--session",
    options.session,
  ];
}

export function buildCloseSessionArgs(session: string): string[] {
  return ["close", "--session", session];
}

function formatFailureDetail(result: ProcessResult): string {
  const detail = (result.stderr || result.stdout).trim();
  return detail ? `\n${detail}` : "";
}

function runAgentDevice(
  runner: ProcessRunner,
  args: readonly string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv },
): ProcessResult {
  return runner.run("pnpm", ["exec", "agent-device", ...args], {
    cwd: options.cwd,
    ...(options.env !== undefined ? { env: options.env } : {}),
  });
}

export interface DeviceLockHandle {
  readonly token: string;
  readonly owner: string;
}

export function acquireDevMobileDeviceLock(options: {
  runner: ProcessRunner;
  lockScriptPath: string;
  cwd: string;
  deviceId: string;
  owner: string;
  pid: number;
  command?: string;
  env?: NodeJS.ProcessEnv;
}): DeviceLockHandle {
  const args = [
    options.lockScriptPath,
    "acquire",
    options.owner,
    "--device",
    options.deviceId,
    "--pid",
    String(options.pid),
    ...(options.command !== undefined && options.command.length > 0
      ? ["--command", options.command]
      : []),
  ];
  const result = options.runner.run("bash", args, {
    cwd: options.cwd,
    ...(options.env !== undefined ? { env: options.env } : {}),
  });
  if (result.status !== 0) {
    throw new DevMobileOwnershipError(
      `Unable to acquire shared device lock.${formatFailureDetail(result)}`,
    );
  }
  const token = result.stdout.trim();
  if (!token) {
    throw new DevMobileOwnershipError("Shared device lock acquire printed no token.");
  }
  return { token, owner: options.owner };
}

export function releaseDevMobileDeviceLock(options: {
  runner: ProcessRunner;
  lockScriptPath: string;
  cwd: string;
  token: string;
  env?: NodeJS.ProcessEnv;
}): void {
  const result = options.runner.run("bash", [options.lockScriptPath, "release", options.token], {
    cwd: options.cwd,
    ...(options.env !== undefined ? { env: options.env } : {}),
  });
  if (result.status !== 0) {
    throw new DevMobileOwnershipError(
      `Failed to release shared device lock.${formatFailureDetail(result)}`,
    );
  }
}

export interface AgentDeviceSessionEntry {
  readonly name: string;
  readonly platform?: string;
  readonly deviceId?: string;
}

function firstString(...values: readonly unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

function extractSessionList(parsed: unknown): unknown[] | undefined {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== "object") return undefined;
  const record = parsed as Record<string, unknown>;
  if (Array.isArray(record["sessions"])) return record["sessions"];
  const data = record["data"];
  if (
    data &&
    typeof data === "object" &&
    Array.isArray((data as Record<string, unknown>)["sessions"])
  ) {
    return (data as Record<string, unknown>)["sessions"] as unknown[];
  }
  return undefined;
}

/** Parse `agent-device session list --json` across both wrapped and bare JSON shapes. */
export function parseAgentDeviceSessionList(raw: string): AgentDeviceSessionEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new DevMobileOwnershipError(
      "agent-device session list did not return JSON; cannot verify session ownership.",
    );
  }
  if (
    parsed &&
    typeof parsed === "object" &&
    (parsed as Record<string, unknown>)["success"] === false
  ) {
    throw new DevMobileOwnershipError(
      "agent-device session list reported failure; cannot verify session ownership.",
    );
  }
  const sessions = extractSessionList(parsed);
  if (!sessions) {
    throw new DevMobileOwnershipError(
      "Unexpected agent-device session list JSON shape; cannot verify session ownership.",
    );
  }
  const entries: AgentDeviceSessionEntry[] = [];
  for (const item of sessions) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const name = firstString(record["name"], record["session"]);
    if (!name) continue;
    const device =
      record["device"] && typeof record["device"] === "object"
        ? (record["device"] as Record<string, unknown>)
        : undefined;
    const identifiers =
      device?.["identifiers"] && typeof device["identifiers"] === "object"
        ? (device["identifiers"] as Record<string, unknown>)
        : undefined;
    const platform = firstString(device?.["platform"], record["platform"]);
    const deviceId = firstString(
      device?.["id"],
      device?.["deviceId"],
      identifiers?.["deviceId"],
      identifiers?.["udid"],
      identifiers?.["serial"],
      record["deviceId"],
    );
    entries.push({
      name,
      ...(platform !== undefined ? { platform } : {}),
      ...(deviceId !== undefined ? { deviceId } : {}),
    });
  }
  return entries;
}

export function listAgentDeviceSessions(options: {
  runner: ProcessRunner;
  cwd: string;
  env?: NodeJS.ProcessEnv;
}): AgentDeviceSessionEntry[] {
  const result = runAgentDevice(options.runner, ["session", "list", "--json"], {
    cwd: options.cwd,
    ...(options.env !== undefined ? { env: options.env } : {}),
  });
  if (result.status !== 0) {
    throw new DevMobileOwnershipError(
      `Unable to inspect agent-device sessions before claiming a device.${formatFailureDetail(result)}`,
    );
  }
  return parseAgentDeviceSessionList(result.stdout);
}

export function claimDevMobileSession(options: {
  runner: ProcessRunner;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  target: MobileTarget;
  session: string;
}): void {
  const args = buildClaimOpenArgs({ target: options.target, session: options.session });
  const result = runAgentDevice(options.runner, args, {
    cwd: options.cwd,
    ...(options.env !== undefined ? { env: options.env } : {}),
  });
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout).trim();
    const unsupported = /UNSUPPORTED|Unknown flag|not supported/i.test(detail);
    throw new DevMobileAgentDeviceError(
      `Failed to acquire agent-device device claim for session ${options.session}${
        unsupported ? " (app-less open may be unsupported by this agent-device build)" : ""
      }.${formatFailureDetail(result)}\nNo native build, install, or launch was attempted.`,
    );
  }
}

export function launchDevMobileApp(options: {
  runner: ProcessRunner;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  target: MobileTarget;
  session: string;
  metroHost?: string;
  metroPort: number;
}): void {
  const args = buildLaunchOpenArgs({
    target: options.target,
    session: options.session,
    ...(options.metroHost !== undefined ? { metroHost: options.metroHost } : {}),
    metroPort: options.metroPort,
  });
  const result = runAgentDevice(options.runner, args, {
    cwd: options.cwd,
    ...(options.env !== undefined ? { env: options.env } : {}),
  });
  if (result.status !== 0) {
    throw new DevMobileAgentDeviceError(
      `Failed to launch ${MOBILE_BUNDLE_ID} in agent-device session ${options.session}.${formatFailureDetail(result)}`,
    );
  }
}

/** Check an existing agent-device claim before a raw devicectl launch touches the device. */
export function checkAgentDeviceClaim(options: {
  runner: ProcessRunner;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  targetId: string;
}): DeviceClaimStatus {
  const result = runAgentDevice(options.runner, ["device", "status", "--json"], {
    cwd: options.cwd,
    ...(options.env !== undefined ? { env: options.env } : {}),
  });
  if (result.status !== 0) {
    return {
      status: "unknown",
      reason: `agent-device device status failed.${formatFailureDetail(result)}`,
    };
  }
  return parseDeviceClaimStatus(result.stdout, options.targetId);
}

export function closeDevMobileSession(options: {
  runner: ProcessRunner;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  session: string;
}): void {
  const result = runAgentDevice(options.runner, buildCloseSessionArgs(options.session), {
    cwd: options.cwd,
    ...(options.env !== undefined ? { env: options.env } : {}),
  });
  if (result.status !== 0) {
    throw new DevMobileAgentDeviceError(
      `Failed to close agent-device session ${options.session}.${formatFailureDetail(result)}`,
    );
  }
}
