import { AccountSessionExpired } from "@sigo/accounts/client";
import { useEndAccountSession } from "@sigo/accounts/headless";
import { signOutDeletes } from "@sigo/bots/contract";
import { endTrustOnComputers } from "@sigo/environment/client";
import { createContext, useContext } from "react";
import { z } from "zod";

import { confirm } from "../../ui/index.ts";
import { countKeptMessages } from "../bots/bot-outgoing-storage.ts";
import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { deviceKeyEnvironments } from "../environment/device-key.ts";
import { endRemoteDeviceTrust } from "../environment/environment-api.ts";
import { browserRelayAccount } from "../environment/remote-connection.ts";
import { endAccountSession, readAccountEnvironments } from "./account-api.ts";
import { forgetDeviceKeys } from "./forget-device-keys.ts";

// Every sign-out button on Web ends here (ADR-0098): end this browser's trust on each computer it
// can reach, end the account session, then delete the device keys. An expired session never comes
// here and keeps its keys, so signing in again needs no new approval.

/** Ends this browser's trust and returns the names of computers that could not be told. */
async function endBrowserTrust(service: URL, environmentIds: readonly string[]): Promise<string[]> {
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

export const signOutKey = (service: URL) => `sigo:sign-out:v1:${service.origin}`;

const checkpoint = z.object({
  environmentIds: z.array(z.string()),
  unreached: z.array(z.string()),
});

function readCheckpoint(stored: string) {
  if (stored === "notify") return;
  try {
    return checkpoint.safeParse(JSON.parse(stored)).data;
  } catch {
    // An unreadable checkpoint can only restart from the first step.
    return;
  }
}

export function pendingSignOut(service: URL): boolean {
  try {
    return localStorage.getItem(signOutKey(service)) !== null;
  } catch {
    // A browser with storage disabled cannot hold an Account session.
    return false;
  }
}

/** Record the click before the first await, including before the device database opens. */
export function beginSignOut(service: URL) {
  if (!pendingSignOut(service)) localStorage.setItem(signOutKey(service), "notify");
}

/** Signs out of the Service and returns the names of computers that may still list this browser. */
export async function signOut(service: URL, desktopHost?: DesktopHost): Promise<readonly string[]> {
  // Desktop owns the device key and reports unreached computers in its own window.
  if (desktopHost) {
    await endAccountSession(service, desktopHost);
    return [];
  }
  beginSignOut(service);
  return finishSignOut(service);
}

export async function finishSignOut(service: URL): Promise<readonly string[]> {
  const key = signOutKey(service);
  async function finish() {
    // Another tab may have finished while this one waited for the lock.
    const stored = localStorage.getItem(key);
    if (stored === null) return [];
    let progress = readCheckpoint(stored);
    if (!progress) {
      // A failed key read leaves the session intact for a retry.
      const environmentIds = await deviceKeyEnvironments(service.origin);
      const unreached = await endBrowserTrust(service, environmentIds);
      progress = { environmentIds, unreached };
      localStorage.setItem(key, JSON.stringify(progress));
    }
    // Ending an already expired session is idempotent and repeats interrupted local erasure.
    await endAccountSession(service);
    await forgetDeviceKeys(service.origin, progress.environmentIds);
    localStorage.removeItem(key);
    return progress.unreached;
  }
  return navigator.locks ? navigator.locks.request(key, finish) : finish();
}

/**
 * Whether Desktop goes on to sign out. It asks first when messages to a Bot would be lost, as the native window does in
 * its menu. The browser asks in `SignOutGate`.
 */
export async function confirmDesktopSignOut(service: URL | undefined): Promise<boolean> {
  const deletes = service && signOutDeletes(countKeptMessages(service.origin), "this Mac");
  if (!deletes) return true;
  return confirm({
    title: "Sign out?",
    description: deletes,
    confirmText: "Sign out",
    confirmProps: { variant: "destructive" },
  });
}

type AfterSignOut = (unreached: readonly string[]) => void | Promise<void>;
export const SignOutContext = createContext<((service: URL, after: AfterSignOut) => void) | null>(
  null,
);

/** Sign-out mutation shared by every page; `after` receives the computers that could not be told. */
export function useSignOut(service: URL | undefined, after: AfterSignOut) {
  const desktopHost = useDesktopHost();
  const start = useContext(SignOutContext);
  const mutation = useEndAccountSession(
    service?.origin ?? "",
    () =>
      service
        ? signOut(service, desktopHost)
        : Promise.reject(new Error("No Service is selected.")),
    (unreached) => after(unreached),
  );
  // The browser gate outlives the page that initiated sign-out.
  if (start && service && !desktopHost) {
    return { ...mutation, mutate: () => start(service, after) };
  }
  if (!desktopHost) return mutation;
  const askFirst: typeof mutation.mutate = async (...given) => {
    if (await confirmDesktopSignOut(service)) mutation.mutate(...given);
  };
  return { ...mutation, mutate: askFirst };
}
