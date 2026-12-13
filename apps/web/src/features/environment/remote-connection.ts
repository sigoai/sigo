import type { DeviceLabel } from "@sigo/access/contract";
import type { AccountEnvironments, DeviceKey } from "@sigo/relay/contract";

import {
  readAccountEnvironments,
  readAccountToken,
  readServiceRelay,
  requestBootstrapGrant,
} from "../account/account-api.ts";
import { browserDeviceLabel } from "./device-label.ts";

// Remote environment connection material comes from the Account Service: the Relay origin from its discovery document
// (ADR-0040), the Environment public key (to verify the Environment signature in the E2E handshake), and the Account JWT
// (so Relay admits the tunnel). By default, the browser trusts the Environment public key returned by the linked Service
// (ADR-0002 "Consequences").

/**
 * Source of Account-side credentials when opening a computer via Relay (SIGO-167): the browser uses its stored
 * Bearer token to request the Account Service directly; the desktop renderer has no Bearer token, so the main
 * process proxies requests over IPC (providing only JWTs and one-time grants; see `host-relay-account.ts`).
 */
export interface RelayAccount {
  /** Relay origin advertised by the Service's `/.well-known/sigo`; tunnels never connect to the Service origin. */
  relay(signal?: AbortSignal): Promise<URL>;
  /** Account "My computers": names and Environment public keys. */
  environments(signal?: AbortSignal): Promise<AccountEnvironments["environments"]>;
  /** Account JWT (15 min) used by Relay to admit tunnels. Throws `AccountSessionExpired` if expired. */
  token(signal?: AbortSignal): Promise<string>;
  /** Requests a one-time BootstrapGrant for this device's public key. Throws `GrantRefused` / `AccountSessionExpired` on refusal or expiry. */
  grant(environmentId: string, key: DeviceKey, signal?: AbortSignal): Promise<string>;
  /** Name and type reported to the target computer when redeeming a grant (shown in device list and "New device connected"). */
  label(): DeviceLabel;
}

/** Browser: Account session on the selected Service (Bearer in localStorage), device name from User-Agent. */
export function browserRelayAccount(service: URL): RelayAccount {
  return {
    relay: (signal) => readServiceRelay(service, signal),
    environments: async (signal) => (await readAccountEnvironments(service, signal)).environments,
    token: (signal) => readAccountToken(service, signal),
    grant: (environmentId, key, signal) =>
      requestBootstrapGrant(service, environmentId, key, signal),
    label: () => browserDeviceLabel(),
  };
}

/** Computer opened via Relay: Environment ID on the selected Service (whose discovery names the Relay origin). */
export interface RemoteEnvironment {
  readonly service: URL;
  readonly environmentId: string;
}

/** Account JWT expires in 15 minutes; refresh early so it does not expire mid-handshake. */
const TOKEN_REFRESH_MS = 10 * 60 * 1000;

/** Computer is not in the Account (unlinked or belongs to another Account). */
export class EnvironmentNotInAccountError extends Error {
  override name = "EnvironmentNotInAccountError";
}

type AccountEnvironment = AccountEnvironments["environments"][number];

export interface RemoteConnection {
  /** Relay origin for this computer's tunnels, read from the Service's discovery document. */
  relay(): Promise<URL>;
  /** Computer registered in the Account: name and Environment public key. */
  environment(): Promise<AccountEnvironment>;
  refreshEnvironment(): Promise<AccountEnvironment>;
  credential(): Promise<string>;
  /** Requests a one-time grant for this device's public key to access this computer. */
  grant(key: DeviceKey, signal?: AbortSignal): Promise<string>;
  /** Name and type reported when redeeming a grant. */
  label(): DeviceLabel;
}

export function remoteConnection(
  { environmentId }: RemoteEnvironment,
  account: RelayAccount,
  lifetime?: AbortSignal,
): RemoteConnection {
  let environment: Promise<AccountEnvironment> | undefined;
  let token: { value: Promise<string>; issuedAt: number } | undefined;
  lifetime?.addEventListener(
    "abort",
    () => {
      environment = undefined;
      token = undefined;
    },
    { once: true },
  );
  function readEnvironment(refresh = false) {
    if (lifetime?.aborted) return Promise.reject(lifetime.reason);
    if (!refresh && environment) return environment;
    const current = account.environments(lifetime).then((environments) => {
      const found = environments.find(({ id }) => id === environmentId);
      if (!found) throw new EnvironmentNotInAccountError("Environment is not in this account.");
      return found;
    });
    // Do not cache failures so the next retry fetches again.
    environment = current;
    void current.catch(() => {
      if (environment === current) environment = undefined;
    });
    return current;
  }
  return {
    relay: () => account.relay(lifetime),
    environment: readEnvironment,
    refreshEnvironment: () => readEnvironment(true),
    credential() {
      if (lifetime?.aborted) return Promise.reject(lifetime.reason);
      if (!token || Date.now() - token.issuedAt > TOKEN_REFRESH_MS) {
        const value = account.token(lifetime);
        token = { value, issuedAt: Date.now() };
        value.catch(() => {
          if (token?.value === value) token = undefined;
        });
      }
      return token.value;
    },
    grant: (key, signal) => account.grant(environmentId, key, signal),
    label: () => account.label(),
  };
}
