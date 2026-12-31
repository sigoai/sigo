import {
  AccountApi,
  AccountSessionExpired,
  RelayOrigins,
  type ServiceProbe as AccountServiceProbe,
} from "@sigo/accounts/client";
import {
  isLoopbackOrigin,
  WEB_SIGN_IN_ORIGIN_PARAM,
  WEB_SIGN_IN_PATH,
  type AccountProvider,
  type AccountSession,
  type AddDeviceLogin,
  type DeviceReview,
  type EnvironmentRemovalResult,
  type WebHandoff,
} from "@sigo/accounts/contract";
import type { AccountEnvironments, DeviceKey } from "@sigo/relay/contract";

import { clearChatViews } from "../conversations/chat-view-choices.ts";
import { hasDesktopHostTransport, type DesktopHost } from "../desktop-host/desktop-host.ts";
import { authorizeWebService, clearWebService } from "../security/access-scopes.ts";
import { reopenListedComputers } from "../security/reopen-listed-computers.ts";
import { clearLastLocation } from "../shell/last-location.ts";
import { eraseLegacyWorkspaceReplicas } from "../tasks/legacy-workspace-replicas.ts";
import { forgetDeviceKeys } from "./forget-device-keys.ts";
import { tokenKey } from "./official-site.ts";
import { pageOrigin } from "./page-location.ts";

export {
  AccountSessionExpired,
  AppleRevokeError,
  GrantRefused,
  OwnedWorkspacesRequireActionError,
  ServiceDiscoveryUnavailable,
  StaleSessionError,
} from "@sigo/accounts/client";

// Account routes: Web and Service are cross-origin and use Bearer sessions; tokens are stored in browser localStorage keyed by service origin.
// Requests go through the shared AccountApi; when the service reports an expired session (AccountSessionExpired), drop the local token so the next account read returns to sign-in.

function loadToken(service: URL) {
  if (hasDesktopHostTransport()) return undefined;
  try {
    return localStorage.getItem(tokenKey(service)) ?? undefined;
  } catch {
    // Treat disabled storage (e.g. private browsing) as signed out.
    return undefined;
  }
}

/** Read the stored Account Bearer token for the selected Service origin; undefined when signed out or in Desktop host mode. */
export function readAccountBearerToken(service: URL): string | undefined {
  return loadToken(service);
}

function saveToken(service: URL, token: string | undefined) {
  if (hasDesktopHostTransport()) return;
  try {
    if (token) localStorage.setItem(tokenKey(service), token);
    else localStorage.removeItem(tokenKey(service));
  } catch {
    // When storage cannot be written, this page still works, but a reload will require signing in again.
  }
}

function api(service: URL, desktopHost?: DesktopHost, signal?: AbortSignal) {
  return new AccountApi(service, {
    bearer: desktopHost
      ? () => desktopHost.getToken({ serviceOrigin: service.origin, signal })
      : () => loadToken(service),
    webOrigin: pageOrigin(),
    redirect: "error",
  });
}

/** Drop the local token and rethrow when the session has expired; rethrow other errors as-is. */
async function withSession<T>(
  service: URL,
  run: (api: AccountApi) => Promise<T>,
  desktopHost?: DesktopHost,
  signal?: AbortSignal,
): Promise<T> {
  if (desktopHost) {
    return run(api(service, desktopHost, signal));
  }
  const bearer = loadToken(service);
  try {
    return await run(api(service));
  } catch (error) {
    if (error instanceof AccountSessionExpired && bearer && loadToken(service) === bearer) {
      saveToken(service, undefined);
      void clearWebService(service.origin);
    }
    throw error;
  }
}

/**
 * Top-level URL to start third-party sign-in. Local workbench pages (loopback origin) attach their own
 * origin so the service returns here after sign-in; hosted Web omits it and returns to the service's configured Web.
 */
export function signInHref(service: URL, provider: AccountProvider) {
  const url = new URL(`${WEB_SIGN_IN_PATH}/${provider}`, service);
  const page = pageOrigin();
  if (isLoopbackOrigin(page)) url.searchParams.set(WEB_SIGN_IN_ORIGIN_PARAM, page);
  return url.href;
}

/** Service check result when switching or opening a service: besides metadata checks, covers malformed addresses and unreachable hosts. */
export type ServiceProbe = AccountServiceProbe | { ok: false; reason: "invalid_address" };

/** Read `/.well-known/sigo` to check whether the service can be used by this web app; throws normally if aborted by the caller. */
export async function probeService(service: URL, signal?: AbortSignal): Promise<ServiceProbe> {
  const probe = await api(service).probe(signal);
  if (probe.ok) relayOrigins.remember(service, new URL(probe.metadata.relay));
  return probe;
}

/** Relay origins read from each Service's discovery document, kept for this page's lifetime (a reload reads again). */
const relayOrigins = new RelayOrigins((service) => api(service).readRelay());

/**
 * Relay origin of the Service (ADR-0040): every Relay WebSocket and Live Preview URL is built from it, never from the
 * Service origin. Throws ServiceDiscoveryUnavailable when discovery cannot be read.
 */
export function readServiceRelay(service: URL, signal?: AbortSignal): Promise<URL> {
  return relayOrigins.get(service, signal);
}

const handoffResults = new Map<string, Promise<string | undefined>>();

/**
 * Redeem the sign-in result from the URL hash at most once: store and return the exact Bearer token on success.
 * Repeated calls for the same token (e.g. route guard re-runs) share the same promise so the one-time token is never redeemed twice.
 */
export function redeemHandoff(service: URL, handoff: WebHandoff): Promise<string | undefined> {
  if (handoff.kind === "error") return Promise.resolve(undefined);
  let result = handoffResults.get(handoff.token);
  if (!result) {
    result = (async () => {
      const token = await api(service).redeemWebHandoff(handoff.token);
      if (token) {
        if (loadToken(service)) await clearWebService(service.origin);
        else await eraseLegacyWorkspaceReplicas(service.origin);
        await authorizeWebService(service.origin);
        saveToken(service, token);
      }
      return token;
    })();
    handoffResults.set(handoff.token, result);
  }
  return result;
}

/** Read the current account session; drop the local token and return null if signed out, expired, or revoked. */
export async function readAccountSession(
  service: URL,
  signal?: AbortSignal,
  desktopHost?: DesktopHost,
): Promise<AccountSession> {
  if (desktopHost) {
    const token = await desktopHost.getToken({ serviceOrigin: service.origin, signal });
    if (!token) return null;
    const { accountId } = desktopHost.getSnapshot();
    const current = () => {
      signal?.throwIfAborted();
      const snapshot = desktopHost.getSnapshot();
      return (
        snapshot.status === "authenticated" &&
        snapshot.serviceOrigin === service.origin &&
        snapshot.accountId === accountId
      );
    };
    const readWith = (jwt: string) =>
      new AccountApi(service, {
        bearer: () => jwt,
        webOrigin: pageOrigin(),
        redirect: "error",
      }).readSession(signal);
    const first = await readWith(token);
    if (!current()) return null;
    if (first) {
      await authorizeWebService(service.origin);
      return current() ? first : null;
    }
    const refreshed = await desktopHost.getToken({
      forceRefresh: true,
      serviceOrigin: service.origin,
      signal,
    });
    if (!current()) return null;
    if (!refreshed || refreshed === token) {
      desktopHost.requestNativeSignIn("expired", service.origin);
      return null;
    }
    const retry = await readWith(refreshed);
    if (!current()) return null;
    if (retry) {
      await authorizeWebService(service.origin);
      return current() ? retry : null;
    }
    desktopHost.requestNativeSignIn("expired", service.origin);
    return null;
  }
  const bearer = loadToken(service);
  const account: AccountSession = await api(service).readSession(signal);
  if (loadToken(service) !== bearer) return null;
  if (!account && bearer) {
    saveToken(service, undefined);
    void clearWebService(service.origin);
  }
  return account;
}

/** Ends the account session only. Pages sign out through `sign-out.ts`, which also ends device trust. */
export async function endAccountSession(service: URL, desktopHost?: DesktopHost): Promise<void> {
  if (desktopHost) {
    desktopHost.signOut(service.origin);
    await clearWebService(service.origin);
    return;
  }
  await api(service).signOut();
  saveToken(service, undefined);
  clearLastLocation(service.origin);
  clearChatViews(service.origin);
  await clearWebService(service.origin);
}

/** Account computer quota and linked environments ("My computers"). */
export async function readAccountEnvironments(
  service: URL,
  signal?: AbortSignal,
  desktopHost?: DesktopHost,
): Promise<AccountEnvironments> {
  const listed = await withSession(
    service,
    (account) => account.readEnvironments(signal),
    desktopHost,
    signal,
  );
  signal?.throwIfAborted();
  // The list does not wait for the erasure of local data.
  void reopenListedComputers(
    service.origin,
    listed.environments.map(({ id }) => id),
  );
  return listed;
}

/** "My computers": remove an offline computer, guarded by the link generation read from the list (decision 0103). */
export function removeAccountEnvironment(
  service: URL,
  environmentId: string,
  generation: string,
  desktopHost?: DesktopHost,
): Promise<EnvironmentRemovalResult> {
  return withSession(
    service,
    (account) => account.removeEnvironment(environmentId, generation),
    desktopHost,
  );
}

/** Account JWT (15 min): Relay admits browser tunnels with it; it only proves the account and cannot be used as an AccessSession. */
export function readAccountToken(service: URL, signal?: AbortSignal): Promise<string> {
  return withSession(service, (account) => account.readAccountToken(signal));
}

/** Request a one-time BootstrapGrant (60s, scoped to this computer) for this device's public key. */
export function requestBootstrapGrant(
  service: URL,
  environmentId: string,
  key: DeviceKey,
  signal?: AbortSignal,
): Promise<string> {
  return withSession(service, (account) =>
    account.requestBootstrapGrant(environmentId, key, signal),
  );
}

/** Current status of the device code; reading claims it under the current account on the service. Returns undefined if expired or invalid. */
export function readDeviceReview(
  service: URL,
  userCode: string,
  signal?: AbortSignal,
): Promise<DeviceReview | undefined> {
  return withSession(service, (account) => account.readDeviceReview(userCode, signal));
}

/** Approve or deny the device code. Do not auto-retry when the outcome is unknown; let the user act again on the page. */
export function decideDevice(
  service: URL,
  userCode: string,
  decision: "approve" | "deny",
): Promise<void> {
  return withSession(service, (account) => account.decideDevice(userCode, decision));
}

/**
 * Delete the account: the service unlinks all computers under the account, removes sessions and sign-in identities, then clears the local token and device keys.
 * Do not auto-retry when the outcome is unknown; let the user act again on the page.
 */
export async function deleteAccount(service: URL, desktopHost?: DesktopHost): Promise<void> {
  if (desktopHost) {
    await desktopHost.deleteAccount(service.origin);
    await clearWebService(service.origin);
    return;
  }
  await withSession(service, (account) => account.deleteAccount());
  saveToken(service, undefined);
  clearLastLocation(service.origin);
  clearChatViews(service.origin);
  await clearWebService(service.origin);
  await forgetDeviceKeys(service.origin).catch(() => {
    // The account is gone already; a key left behind opens nothing without one.
  });
}

/** "Add phone": issue a one-time sign-in handoff credential (5 min) using this page's account session for the QR code. */
export function issueAddDeviceLogin(service: URL, signal?: AbortSignal): Promise<AddDeviceLogin> {
  return withSession(service, (account) => account.issueAddDeviceLogin(signal));
}

/** Revoke an unused sign-in handoff credential when closing the QR code or generating a new code. */
export function cancelAddDeviceLogin(service: URL, token: string): Promise<void> {
  return withSession(service, (account) => account.cancelAddDeviceLogin(token));
}
