import { AccountSessionExpired } from "@sigo/accounts/client";
import { useEndAccountSession } from "@sigo/accounts/headless";
import { endTrustOnComputers } from "@sigo/environment/client";

import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { deleteDeviceKeys, deviceKeyEnvironments } from "../environment/device-key.ts";
import { endRemoteDeviceTrust } from "../environment/environment-api.ts";
import { browserRelayAccount } from "../environment/remote-connection.ts";
import { authorizeWebEnvironment } from "../security/access-scopes.ts";
import { endAccountSession, readAccountEnvironments } from "./account-api.ts";

// Every sign-out button on Web ends here (ADR-0098): end this browser's trust on each computer it
// can reach, end the account session, then delete the device keys. An expired session never comes
// here and keeps its keys, so signing in again needs no new approval.

/** Ends this browser's trust and returns the names of computers that could not be told. */
async function endBrowserTrust(
  service: URL,
  environmentIds: readonly string[],
): Promise<readonly string[]> {
  if (environmentIds.length === 0) return [];
  const listed = await readAccountEnvironments(service).catch((error: unknown) => {
    // Without a session no computer can be reached or named.
    if (error instanceof AccountSessionExpired) return undefined;
    throw error;
  });
  if (!listed) return ["your computers"];
  const account = browserRelayAccount(service);
  // A computer that left the account cannot be reached; its key is deleted with the others.
  const computers = listed.environments.filter(({ id }) => environmentIds.includes(id));
  return endTrustOnComputers(computers, (environmentId, signal) =>
    endRemoteDeviceTrust({ via: "relay", service, environmentId, account }, signal),
  );
}

/** Signs out of the Service and returns the names of computers that may still list this browser. */
export async function signOut(service: URL, desktopHost?: DesktopHost): Promise<readonly string[]> {
  // Desktop owns the device key and reports unreached computers in its own window.
  if (desktopHost) {
    await endAccountSession(service, desktopHost);
    return [];
  }
  const { origin } = service;
  // Keys that cannot be read stop the sign-out here, while it can still be retried: without them no computer is told.
  const environmentIds = await deviceKeyEnvironments(origin);
  const unreached = await endBrowserTrust(service, environmentIds);
  await endAccountSession(service);
  // Keys go last: while the Service scope is open, a tab that reconnects without a key would
  // create one and enroll this browser again. A revoked key is only refused.
  const added = await deviceKeyEnvironments(origin).catch(() => {
    // The keys known from the start still go.
    return [];
  });
  const held = [...new Set([...environmentIds, ...added])];
  await deleteDeviceKeys(origin, held);
  // The next key is a new device: a refusal recorded for the old one does not apply to it.
  await Promise.all(
    held.map((environmentId) =>
      authorizeWebEnvironment({ origin, environmentId }).catch(() => {
        // The computer stays closed here; Reconnect on its page opens it.
      }),
    ),
  );
  return unreached;
}

/** Sign-out mutation shared by every page; `after` receives the computers that could not be told. */
export function useSignOut(
  service: URL | undefined,
  after: (unreached: readonly string[]) => void | Promise<void>,
) {
  const desktopHost = useDesktopHost();
  return useEndAccountSession(
    service?.origin ?? "",
    () =>
      service
        ? signOut(service, desktopHost)
        : Promise.reject(new Error("No Service is selected.")),
    (unreached) => after(unreached),
  );
}
