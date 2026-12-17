import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { errorMessage } from "./errors.ts";

// Shared per-device/display directory lock and read-only agent-device claim check for
// design:conformance simulator capture. All side effects use the acceptance helper so raw
// simulator work honors the same ownership contracts as agent-device sessions.

export type DeviceLockScope =
  | { readonly kind: "device"; readonly id: string }
  | { readonly kind: "display" };

/** Shared local-device directory lock (`<git common dir>/device-locks/`). */
export type DeviceLock = {
  /** Acquires the lock and returns its release callback; rejects with holder/recovery text when busy. */
  acquire: (owner: string, scope: DeviceLockScope) => Promise<() => Promise<void>>;
};

export type DeviceClaimStatus =
  | { readonly status: "free" }
  | {
      readonly status: "claimed";
      readonly holder: string;
      readonly blockedBy?: string;
      readonly session?: string;
    }
  | { readonly status: "unknown"; readonly reason: string };

export type DeviceClaimChecker = (deviceId: string) => Promise<DeviceClaimStatus>;

const DEVICE_LOCK_SCRIPT = fileURLToPath(new URL("../../accept/device-lock.sh", import.meta.url));
const run = promisify(execFile);

function stderrText(error: unknown): string {
  if (!error || typeof error !== "object" || !("stderr" in error)) return "";
  const stderr = (error as { stderr?: unknown }).stderr;
  if (typeof stderr === "string") return stderr.trim();
  if (Buffer.isBuffer(stderr)) return stderr.toString("utf8").trim();
  return "";
}

async function runDeviceLockHelper(root: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await run("bash", [DEVICE_LOCK_SCRIPT, ...args], { cwd: root });
    return stdout.trim();
  } catch (error) {
    throw new Error(stderrText(error) || errorMessage(error), { cause: error });
  }
}

/** Shared per-device directory lock backed by `tooling/accept/device-lock.sh`. */
export function sharedDeviceLock(root: string): DeviceLock {
  return {
    acquire: async (owner, scope) => {
      const token = await runDeviceLockHelper(root, [
        "acquire",
        owner,
        ...(scope.kind === "display" ? ["--display"] : ["--device", scope.id]),
        "--pid",
        String(process.pid),
        "--command",
        "design:conformance",
      ]);
      if (token === "") throw new Error("device-lock.sh acquire returned no token");
      return async () => {
        await runDeviceLockHelper(root, ["release", token]);
      };
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function recordDeviceId(entry: Record<string, unknown>): string | undefined {
  const device = asRecord(entry["device"]);
  const identifiers = asRecord(device?.["identifiers"]);
  return (
    nonEmptyString(device?.["id"]) ??
    nonEmptyString(device?.["udid"]) ??
    nonEmptyString(device?.["serial"]) ??
    nonEmptyString(identifiers?.["deviceId"]) ??
    nonEmptyString(identifiers?.["udid"]) ??
    nonEmptyString(identifiers?.["serial"]) ??
    nonEmptyString(entry["deviceId"]) ??
    nonEmptyString(entry["udid"]) ??
    nonEmptyString(entry["serial"])
  );
}

function matchesTarget(entry: Record<string, unknown>, targetId: string): boolean {
  if (recordDeviceId(entry) === targetId) return true;
  const device = asRecord(entry["device"]);
  const key = nonEmptyString(entry["deviceKey"]);
  return Boolean(device && key?.endsWith(`:${targetId}`));
}

function claimHolder(entry: Record<string, unknown>): {
  holder: string;
  blockedBy?: string;
  session?: string;
} {
  const owner = asRecord(entry["owner"]);
  const session = nonEmptyString(owner?.["session"]);
  const workspace = nonEmptyString(owner?.["workspace"]);
  const stateDir = nonEmptyString(owner?.["stateDir"]);
  const blockedBy = nonEmptyString(entry["blockedBy"]);
  const holder =
    session ??
    workspace ??
    stateDir ??
    blockedBy ??
    nonEmptyString(entry["name"]) ??
    "unknown holder";
  return {
    holder,
    ...(blockedBy !== undefined ? { blockedBy } : {}),
    ...(session !== undefined ? { session } : {}),
  };
}

/** Parse `agent-device device status --json` and report whether `targetId` is claimed. */
export function parseDeviceClaimStatus(raw: string, targetId: string): DeviceClaimStatus {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return {
      status: "unknown",
      reason: `agent-device device status did not return JSON: ${errorMessage(error)}`,
    };
  }
  const envelope = asRecord(parsed);
  if (!envelope) return { status: "unknown", reason: "Unexpected device status JSON shape." };
  if (envelope["success"] === false) {
    return { status: "unknown", reason: "agent-device device status reported failure." };
  }
  const data = asRecord(envelope["data"]) ?? envelope;
  const devices = Array.isArray(data["devices"]) ? data["devices"] : [];
  for (const item of devices) {
    const entry = asRecord(item);
    if (!entry || !matchesTarget(entry, targetId)) continue;
    if (entry["acquirable"] === true && !entry["owner"]) continue;
    return { status: "claimed", ...claimHolder(entry) };
  }
  const claims = Array.isArray(data["claims"]) ? data["claims"] : [];
  for (const item of claims) {
    const entry = asRecord(item);
    if (!entry || !matchesTarget(entry, targetId)) continue;
    return { status: "claimed", ...claimHolder(entry) };
  }
  return { status: "free" };
}

/** Run `pnpm exec agent-device device status --json` from `root` and inspect `deviceId`. */
export function sharedDeviceClaim(root: string): DeviceClaimChecker {
  return async (deviceId) => {
    try {
      const { stdout } = await run("pnpm", ["exec", "agent-device", "device", "status", "--json"], {
        cwd: root,
      });
      return parseDeviceClaimStatus(stdout, deviceId);
    } catch (error) {
      return {
        status: "unknown",
        reason: `Unable to check agent-device device claims: ${errorMessage(error)}`,
      };
    }
  };
}
