import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import type { DevMobileSessionIdentity } from "./dev-mobile-agent-session.ts";
import type { AgentDeviceSessionEntry } from "./dev-mobile-agent-session.ts";
import type { MobileTarget } from "./dev-mobile-targets.ts";

// Local per-checkout ownership metadata for manual `dev:mobile` handoff sessions and the
// fail-closed reuse decision that protects sessions owned by another checkout or process.

export const devMobileSessionRecordSchema = z.object({
  version: z.literal(1),
  owner: z.literal("dev-mobile"),
  session: z.string(),
  ownerLabel: z.string(),
  checkoutRoot: z.string(),
  checkoutHash: z.string(),
  platform: z.enum(["ios", "android"]),
  targetId: z.string(),
  deviceHash: z.string(),
  updatedAt: z.string(),
});

export type DevMobileSessionRecord = z.infer<typeof devMobileSessionRecordSchema>;

function sanitizeSessionKey(session: string): string {
  return session.replace(/[^a-zA-Z0-9._-]/g, "_");
}

export function devMobileSessionRecordPath(stateDir: string, session: string): string {
  return join(stateDir, `agent-device-session-${sanitizeSessionKey(session)}.json`);
}

export function readDevMobileSessionRecord(
  stateDir: string,
  session: string,
): DevMobileSessionRecord | undefined {
  const path = devMobileSessionRecordPath(stateDir, session);
  if (!existsSync(path)) return undefined;
  try {
    const parsed = devMobileSessionRecordSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function writeDevMobileSessionRecord(
  stateDir: string,
  record: DevMobileSessionRecord,
): void {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  writeFileSync(
    devMobileSessionRecordPath(stateDir, record.session),
    `${JSON.stringify(record, null, 2)}\n`,
  );
}

export function removeDevMobileSessionRecord(stateDir: string, session: string): void {
  rmSync(devMobileSessionRecordPath(stateDir, session), { force: true });
}

export type ExistingSessionDecision =
  | { readonly status: "absent" }
  | { readonly status: "reuse" }
  | { readonly status: "conflict"; readonly reason: string; readonly message: string };

function sessionMatchesTarget(entry: AgentDeviceSessionEntry, target: MobileTarget): boolean {
  return entry.platform === target.platform && entry.deviceId === target.id;
}

function recordMatchesIdentity(options: {
  record: DevMobileSessionRecord;
  identity: DevMobileSessionIdentity;
  target: MobileTarget;
}): boolean {
  const { record, identity, target } = options;
  return (
    record.session === identity.session &&
    record.owner === "dev-mobile" &&
    record.ownerLabel === identity.ownerLabel &&
    record.checkoutRoot === identity.checkoutRealpath &&
    record.checkoutHash === identity.checkoutHash &&
    record.platform === target.platform &&
    record.targetId === target.id &&
    record.deviceHash === identity.deviceHash
  );
}

function ownershipConflictMessage(options: {
  identity: DevMobileSessionIdentity;
  reason: string;
}): string {
  const { identity, reason } = options;
  return [
    `Refusing to reuse agent-device session ${identity.session}: ${reason}.`,
    "Inspect the current sessions and device claims before retrying:",
    "  pnpm exec agent-device session list --json",
    "Do not reuse or close another owner's session. If you own it, release it with:",
    `  pnpm exec agent-device close --session ${identity.session}`,
  ].join("\n");
}

/** Decide whether an existing session may be reused, or fail with holder/recovery guidance. */
export function evaluateExistingSessionOwnership(options: {
  identity: DevMobileSessionIdentity;
  target: MobileTarget;
  sessions: readonly AgentDeviceSessionEntry[];
  record?: DevMobileSessionRecord;
}): ExistingSessionDecision {
  const existing = options.sessions.find((entry) => entry.name === options.identity.session);
  if (!existing) return { status: "absent" };
  if (!sessionMatchesTarget(existing, options.target)) {
    const holder = `${existing.platform ?? "unknown platform"} ${existing.deviceId ?? "unknown device"}`;
    const reason = `existing session is bound to ${holder}, not ${options.target.platform} ${options.target.id}`;
    return {
      status: "conflict",
      reason,
      message: ownershipConflictMessage({ identity: options.identity, reason }),
    };
  }
  if (!options.record) {
    const reason = "no local dev:mobile ownership metadata exists for this session";
    return {
      status: "conflict",
      reason,
      message: ownershipConflictMessage({ identity: options.identity, reason }),
    };
  }
  if (
    !recordMatchesIdentity({
      record: options.record,
      identity: options.identity,
      target: options.target,
    })
  ) {
    const reason = "local ownership metadata does not match this checkout, platform, and target";
    return {
      status: "conflict",
      reason,
      message: ownershipConflictMessage({ identity: options.identity, reason }),
    };
  }
  return { status: "reuse" };
}
