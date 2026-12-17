// Parses `agent-device device status --json` without joining a device session. The ownership
// lifecycle checks physical-iPhone claims after taking the per-device lock and before devicectl.

export type DeviceClaimStatus =
  | { readonly status: "free" }
  | {
      readonly status: "claimed";
      readonly holder: string;
      readonly blockedBy?: string;
      readonly session?: string;
    }
  | { readonly status: "unknown"; readonly reason: string };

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
      reason: `agent-device device status did not return JSON: ${
        error instanceof Error ? error.message : String(error)
      }`,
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
