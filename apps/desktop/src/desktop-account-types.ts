import { AccountApi } from "@sigo/accounts/client";
import type { RelayOrigins } from "@sigo/accounts/client";
import {
  accountProviderSchema,
  type AccountProvider,
  type DesktopAccountState,
  type DesktopServiceResult,
  type DesktopSignInFailure,
} from "@sigo/accounts/contract";
import type { AccountLinkStatus } from "@sigo/environment/contract";
import type { AccountEnvironments } from "@sigo/relay/contract";

import type { StoredSession } from "./desktop-account-session.ts";

export type { DesktopAccountState, DesktopServiceResult, DesktopSignInFailure };

export type LinkResult = {
  outcome: "linked" | "quota_reached" | "environment_taken" | "key_changed" | "failed";
  quota?: number;
  /** Locally linked Account name when another Account holds this Computer. */
  linkedTo?: string;
};

/** The Account currently linked to this Computer (reported by Host daemon), or null if unlinked. */
export type EnvironmentLinked = AccountLinkStatus["linked"];

/** Narrow the account-linking result to desktop Account state: still pending or any other termination counts as failed. */
export function linkResult(status: AccountLinkStatus): LinkResult {
  const login = status.login;
  switch (login?.state) {
    case "linked":
      return { outcome: login.state };
    case "environment_taken": {
      if (login.reason === "key_changed") return { outcome: "key_changed" };
      const linked = status.linked;
      const linkedTo = linked?.service === login.service ? linked.accountName : undefined;
      return { outcome: login.state, ...(linkedTo && { linkedTo }) };
    }
    case "quota_reached":
      return { outcome: login.state, ...(login.quota !== undefined && { quota: login.quota }) };
    default:
      return { outcome: "failed" };
  }
}

/** Max wait for reading link status: keeps tray and settings responsive during Host daemon restarts by falling back to the last read value. */
export const LINK_STATUS_TIMEOUT_MS = 3_000;

/** "My computers": computers and quota under the Account, with `self` marking this Computer. */
export type DesktopEnvironments = Omit<AccountEnvironments, "environments"> & {
  environments: (AccountEnvironments["environments"][number] & { self: boolean })[];
};

/** Account API without a session: discovery reads only. */
export function anonymousApi(service: URL) {
  return new AccountApi(service, { bearer: () => undefined, redirect: "error" });
}

/** Design spec: desktop offers only GitHub and Google; Sign in with Apple is only offered on iOS (and Web). */
export function onDesktop(provider: AccountProvider) {
  return provider !== "apple";
}

/** Reads sign-in providers from discovery, falling back to GitHub and Google when the Service is unavailable. */
export async function readProviders(
  relayOrigins: RelayOrigins,
  service: URL,
): Promise<AccountProvider[]> {
  const probe = await anonymousApi(service)
    .probe()
    .catch((error: unknown) => {
      console.error(error);
      return undefined;
    });
  if (probe?.ok) relayOrigins.remember(service, new URL(probe.metadata.relay));
  const providers = probe?.ok ? probe.metadata.providers.filter(onDesktop) : [];
  return providers.length > 0 ? providers : accountProviderSchema.options.filter(onDesktop);
}

/** Exchanges a browser auth code for a stored Account session. */
export async function exchangeBrowserCode(
  service: URL,
  code: string,
  pending: { provider?: AccountProvider; state: string; verifier: string },
): Promise<StoredSession | undefined> {
  const session = await anonymousApi(service).exchangeBrowserCode(
    code,
    pending.state,
    pending.verifier,
  );
  if (!session) return;
  return {
    service: service.origin,
    token: session.token,
    account: session.user,
    ...(pending.provider && { provider: pending.provider }),
  };
}

/** This Computer's Environment: environment ID and account linking go through Host daemon (Local owner API). */
export interface DesktopEnvironmentPort {
  /** Environment ID used to mark this Computer in "My computers". */
  id(): Promise<string>;
  /** Local Computer display name (honoring SIGO_COMPUTER_NAME); display-only on the browser sign-in page. */
  name?(): Promise<string> | string;
  /** Currently linked Account and the result of the latest link attempt. */
  linkStatus(signal: AbortSignal): Promise<AccountLinkStatus>;
  /** Link this Computer to the Account using an Account session; once linked, Host daemon reconnects to Relay on its own. */
  link(service: URL, bearer: string): Promise<AccountLinkStatus>;
}

export interface DesktopAccountOptions {
  /** Official/default Account Service origin; when unset, desktop runs locally until a self-hosted service is chosen. */
  service: URL | undefined;
  environment: DesktopEnvironmentPort;
  /** Invoked on state changes to notify windows to refresh. */
  onChange(endedOrigin?: string): void;
  /** Invoked when the active Account Service origin changes (so main process can reset CSP assets and reload). */
  onServiceChange?: () => void;
  /**
   * Agent mode (SIGO-538, unpackaged only): an Account session verified from a personal access token. It lives in memory
   * for this run only: never written to the encrypted session file, the Service override is ignored, and sign-out
   * forgets it locally without calling the Service (a token cannot sign out; it is revoked in Settings).
   */
  agent?: { token: string; account: StoredSession["account"] };
}

export { accountProviderSchema };
