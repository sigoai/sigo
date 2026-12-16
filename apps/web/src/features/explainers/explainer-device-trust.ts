import { trustedDevicesSchema } from "@sigo/access/contract";

import { WebApprovalPending } from "../environment/channel-worker-bridge.ts";
import { loadDeviceKey } from "../environment/device-key.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { remoteRefusal } from "../environment/remote-access.ts";
import {
  clearFollowUpTrust,
  readFollowUpTrust,
  saveFollowUpTrust,
  type FollowUpTrustScope,
} from "./explainer-device-trust-storage.ts";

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
  const keys = await loadDeviceKey(`device:${scope.origin}:${scope.environmentId}`);
  if (!keys) return undefined;
  const deviceId = await fingerprint(keys.publicKey);
  const now = Date.now();
  signal.throwIfAborted();
  if (client.access?.signal.aborted) return undefined;
  if (!online) return readFollowUpTrust(scope, deviceId, now) ? keys : undefined;
  const release = client.retainRoute?.();
  try {
    const response = await client.api
      .post("/api/devices", { json: {}, signal, timeout: 6_000, retry: 0 })
      .json();
    const result = trustedDevicesSchema.parse(response);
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
