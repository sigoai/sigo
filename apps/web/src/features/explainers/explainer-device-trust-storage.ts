import type { AccessScopeCleanup } from "@sigo/state";
import { z } from "zod";

const trustLifetimeMs = 7 * 24 * 60 * 60 * 1000;
const trustPrefix = "sigo:explainer-device-trust:v1:";
const trustSchema = z.object({
  deviceId: z.string().regex(/^[a-f0-9]{64}$/),
  checkedAt: z.number().int(),
  generation: z.string(),
});

export interface FollowUpTrustScope {
  origin: string;
  accountId: string;
  environmentId: string;
  generation: string;
}

function servicePrefix(origin: string) {
  return trustPrefix + encodeURIComponent(origin) + ":";
}

function environmentPrefix(origin: string, environmentId: string) {
  return servicePrefix(origin) + encodeURIComponent(environmentId) + ":";
}

function trustKey(scope: FollowUpTrustScope) {
  return environmentPrefix(scope.origin, scope.environmentId) + encodeURIComponent(scope.accountId);
}

export function readFollowUpTrust(
  scope: FollowUpTrustScope,
  deviceId: string,
  now: number,
): boolean {
  try {
    const cached = trustSchema.safeParse(
      JSON.parse(localStorage.getItem(trustKey(scope)) ?? "null"),
    );
    return (
      cached.success &&
      cached.data.deviceId === deviceId &&
      cached.data.generation === scope.generation &&
      cached.data.checkedAt <= now &&
      now - cached.data.checkedAt < trustLifetimeMs
    );
  } catch {
    // Corrupt or inaccessible local data cannot establish previous trust.
    return false;
  }
}

export function saveFollowUpTrust(
  scope: FollowUpTrustScope,
  deviceId: string,
  checkedAt: number,
): void {
  try {
    localStorage.setItem(
      trustKey(scope),
      JSON.stringify({ deviceId, checkedAt, generation: scope.generation }),
    );
  } catch {
    // Online trust is usable even when this browser declines offline storage.
  }
}

export function clearFollowUpTrust(scope: FollowUpTrustScope): void {
  localStorage.removeItem(trustKey(scope));
}

export function eraseExplainerDeviceTrust(scope: AccessScopeCleanup): void {
  const prefix =
    scope.kind === "service"
      ? servicePrefix(scope.origin)
      : environmentPrefix(scope.origin, scope.environmentId);
  for (const key of Object.keys(localStorage))
    if (key.startsWith(prefix)) localStorage.removeItem(key);
}
