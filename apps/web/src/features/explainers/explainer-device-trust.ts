import { listTrustedDevices } from "@sigo/environment/client";

import { WebApprovalPending } from "../environment/channel-worker-bridge.ts";
import { deviceKeyScope, loadDeviceKey } from "../environment/device-key.ts";
import { environmentClient, type EnvironmentClient } from "../environment/environment-api.ts";
import { remoteRefusal } from "../environment/remote-access.ts";
import { canUseWebLease, type WebAccessLease } from "../security/access-scopes.ts";
import {
  clearFollowUpTrust,
  readFollowUpTrust,
  saveFollowUpTrust,
  type FollowUpTrustScope,
} from "./explainer-device-trust-storage.ts";

/** A follow-up must not wait longer than this for the computer to confirm the device. */
const TRUST_CHECK_TIMEOUT_MS = 6_000;

export interface FollowUpRelayDirectory {
  service: Parameters<typeof environmentClient>[0] extends { via: "relay"; service: infer S }
    ? S | undefined
    : never;
  relay: Parameters<typeof environmentClient>[0] extends { via: "relay"; account: infer A }
    ? A | undefined
    : never;
}

export async function resolveFollowUpDevice(
  access: {
    origin?: string | undefined;
    accountId?: string | undefined;
    lease?: WebAccessLease | undefined;
  },
  directory: {
    service:
      | Extract<Parameters<typeof environmentClient>[0], { via: "relay" }>["service"]
      | undefined;
    relay:
      | Extract<Parameters<typeof environmentClient>[0], { via: "relay" }>["account"]
      | undefined;
  },
  computer: { id: string; online: boolean; generation?: string | null | undefined; linkedAt: Date },
  signal: AbortSignal,
): Promise<CryptoKeyPair | null> {
  const { origin, accountId, lease } = access;
  const { service, relay } = directory;
  if (!service || !relay || !origin || !accountId || !lease || !canUseWebLease(lease)) return null;
  const client = environmentClient({
    via: "relay",
    service,
    account: relay,
    environmentId: computer.id,
  });
  return (
    (await followUpDevice(
      {
        origin,
        accountId,
        environmentId: computer.id,
        generation: computer.generation ?? computer.linkedAt.toISOString(),
      },
      computer.online,
      client,
      AbortSignal.any([signal, lease.signal]),
    )) ?? null
  );
}

async function fingerprint(key: CryptoKey): Promise<string> {
  const spki = await crypto.subtle.exportKey("spki", key);
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", spki)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export async function followUpDevice(
  scope: FollowUpTrustScope,
  online: boolean,
  client: EnvironmentClient,
  signal: AbortSignal,
): Promise<CryptoKeyPair | undefined> {
  if (client.target.via !== "relay") return undefined;
  const keys = await loadDeviceKey(deviceKeyScope(scope.origin, scope.environmentId));
  if (!keys) return undefined;
  const deviceId = await fingerprint(keys.publicKey);
  const now = Date.now();
  signal.throwIfAborted();
  if (client.access?.signal.aborted) return undefined;
  if (!online) return readFollowUpTrust(scope, deviceId, now) ? keys : undefined;
  const release = client.retainCalls?.();
  try {
    const result = await listTrustedDevices(
      client.rpc,
      AbortSignal.any([signal, AbortSignal.timeout(TRUST_CHECK_TIMEOUT_MS)]),
    );
    signal.throwIfAborted();
    if (client.access?.signal.aborted) return undefined;
    if (result.currentDeviceId !== deviceId || !result.devices.some(({ id }) => id === deviceId)) {
      clearFollowUpTrust(scope);
      return undefined;
    }
    saveFollowUpTrust(scope, deviceId, now);
    return keys;
  } catch (error) {
    if (remoteRefusal(error) || error instanceof WebApprovalPending) clearFollowUpTrust(scope);
    if (signal.aborted) throw error;
    return undefined;
  } finally {
    release?.();
  }
}
