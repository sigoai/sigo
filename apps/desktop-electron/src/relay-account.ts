import { rmSync } from "node:fs";
import { join } from "node:path";

import { AccountSessionExpired, GrantRefused } from "@sigo/accounts/client";
import { deviceKeySchema, isRelayId, type DeviceKey } from "@sigo/relay/contract";

// Renderer opens other Environments under the Account via Web's Relay client (SIGO-167, ADR-0014):
// the device key lives in non-exportable IndexedDB in the renderer's session partition, and the
// renderer opens the Relay connection itself. The Account Bearer stays in the main process; over
// IPC the renderer can only obtain:
// - An Account JWT for Relay tunnel admission (15 min; proves Account only, cannot be used as an
//   AccessSession or Account session);
// - A one-time BootstrapGrant signed on its behalf for the device public key it presents (60s, valid
//   only for that Environment).
// All other Account session capabilities (reading/writing Account, deleting Account, signing "add
// phone" codes) are not exposed on this path.

/** Two Account-session operations proxied by the main process; provided by `DesktopAccount`. */
export interface RelayAccountSource {
  relayCredential(signal: AbortSignal): Promise<string | undefined>;
  issueGrant(environmentId: string, key: DeviceKey, signal: AbortSignal): Promise<string>;
}

/** Grant signing result: refusal or expired session both return `not_in_account` without leaking error details to the renderer. */
export type RelayGrantReply = { grant: string } | { refused: "not_in_account" };

const ACCOUNT_TIMEOUT_MS = 15_000;

/** Account JWT for Relay admission; null when signed out or session expired. */
export async function readRelayCredential(
  account: Pick<RelayAccountSource, "relayCredential">,
): Promise<string | null> {
  return (await account.relayCredential(AbortSignal.timeout(ACCOUNT_TIMEOUT_MS))) ?? null;
}

/** Request a grant for the device public key presented by the renderer; validate IPC parameters as untrusted input first and throw without calling the Account service if invalid. */
export async function issueRelayGrant(
  account: Pick<RelayAccountSource, "issueGrant">,
  environmentId: unknown,
  key: unknown,
): Promise<RelayGrantReply> {
  const device = deviceKeySchema.strict().safeParse(key);
  if (!isRelayId(environmentId) || !device.success) throw new Error("Invalid grant request.");
  try {
    return {
      grant: await account.issueGrant(
        environmentId,
        device.data,
        AbortSignal.timeout(ACCOUNT_TIMEOUT_MS),
      ),
    };
  } catch (error) {
    if (error instanceof GrantRefused || error instanceof AccountSessionExpired)
      return { refused: "not_in_account" };
    throw error;
  }
}

/**
 * Legacy per-Environment device keys stored by the main process via safeStorage prior to upgrade
 * (`remote-devices.bin`): no longer read, deleted on startup. Desktop re-enrolls as a new Trusted
 * device on those Environments via grants (ADR-0014 "Consequences"), with no compatibility shim.
 */
export function forgetLegacyDeviceKeys(userData: string): void {
  rmSync(join(userData, "remote-devices.bin"), { force: true });
}
