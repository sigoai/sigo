import { MOBILE_APP_ORIGIN } from "@sigo/accounts/contract";
import {
  openStreamThroughRelay,
  requestThroughRelay,
  type RelayTunnelTarget,
} from "@sigo/relay/client";
import {
  MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
  TERMINAL_RECORDS_PATH,
} from "@sigo/terminals/contract";

import { accountApi } from "../account/account-api.ts";
import { readServiceRelay } from "../account/service-relay.ts";
import type { EnvironmentConnection } from "./connection.ts";
import { loadOrCreateDevice } from "./device-key.ts";
import { mobileDeviceLabel } from "./device-label.ts";
import { resetEnvironmentProjectionStores } from "./environment-projection.ts";
import { AccessRefused, joinEnvironment } from "./join.ts";
import { countRelayTraffic } from "./relay-traffic.ts";
import { sessionConnection } from "./session-connection.ts";

// Connect to a computer under the account via Relay: one E2E encrypted tunnel per `/api/*` request, and one long-lived tunnel for the terminal data channel (shared with Web via
// @sigo/relay/client).
// The Relay origin comes from the Service's discovery document (ADR-0040); the environment public key (pin) and account JWT come from the account service;
// by default the app trusts the pin returned by the service (ADR-0002 "Consequences").

/** Account JWT expires after 15 minutes; refresh early so it does not expire mid-handshake. */
const TOKEN_REFRESH_MS = 10 * 60 * 1000;

/** React Native's WebSocket accepts request headers in its 3rd argument; DOM types lack this overload. */
type NativeWebSocket = new (
  url: string,
  protocols: string[],
  options: { headers: Record<string, string> },
) => WebSocket;

function openSocket(url: URL, protocols: string[]) {
  // React Native's runtime WebSocket constructor accepts an extra options argument beyond the DOM type.
  const Socket = WebSocket as unknown as NativeWebSocket;
  // Relay only allows Web origins and the app's own origin; the app explicitly passes its own scheme.
  return new Socket(url.href, protocols, { headers: { Origin: MOBILE_APP_ORIGIN } });
}

/**
 * `knownPin`: a verified environment public key (matching the QR code fingerprint when scanning); this connection uses only this pin without fetching from the account service.
 */
export function relayConnection(
  service: URL,
  environmentId: string,
  knownPin?: string,
): EnvironmentConnection {
  let pin: Promise<string> | undefined =
    knownPin === undefined ? undefined : Promise.resolve(knownPin);
  let credential: { value: Promise<string>; issuedAt: number } | undefined;
  const scope = `relay:${service.origin}|${environmentId}`;
  const account = accountApi(service);

  function readPin(signal: AbortSignal) {
    pin ??= account.readEnvironments(signal).then(({ environments }) => {
      const found = environments.find(({ id }) => id === environmentId);
      if (!found) throw new AccessRefused("not_in_account");
      return found.publicKey;
    });
    // Do not cache failures so the next attempt retries.
    pin.catch(() => {
      pin = undefined;
    });
    return pin;
  }

  function readCredential(signal: AbortSignal) {
    if (!credential || Date.now() - credential.issuedAt > TOKEN_REFRESH_MS) {
      const value = account.readAccountToken(signal);
      credential = { value, issuedAt: Date.now() };
      value.catch(() => {
        if (credential?.value === value) credential = undefined;
      });
    }
    return credential.value;
  }

  async function target(path: string, signal: AbortSignal): Promise<RelayTunnelTarget> {
    const [relay, environmentPin, token] = await Promise.all([
      readServiceRelay(service, signal),
      readPin(signal),
      readCredential(signal),
    ]);
    return {
      relay,
      environmentId,
      pin: environmentPin,
      credential: token,
      openSocket: countRelayTraffic(path, openSocket),
    };
  }

  return sessionConnection({
    id: scope,
    transport: {
      async request(path, body, session, signal, beforeSend) {
        const response = await requestThroughRelay(
          await target(path, signal),
          { path, body: JSON.stringify(body), session },
          signal,
          beforeSend,
        );
        return { ...response, status: response.head.status, session: response.head.session };
      },
      async openRecords(proof, session, signal) {
        return openStreamThroughRelay(
          await target(TERMINAL_RECORDS_PATH, signal),
          {
            path: TERMINAL_RECORDS_PATH,
            body: proof,
            session,
            maxMessageBytes: MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
          },
          signal,
        );
      },
    },
    device: () => loadOrCreateDevice(scope),
    async join(post, signal) {
      const device = await loadOrCreateDevice(scope);
      await joinEnvironment(
        post,
        device,
        (key, grantSignal) => account.requestBootstrapGrant(environmentId, key, grantSignal),
        signal,
        mobileDeviceLabel(),
        { pin: readPin },
      );
    },
  });
}

const connections = new Map<string, EnvironmentConnection>();

/** Reuse one connection per computer so AccessSession and account JWT caches are shared. */
export function relayConnectionFor(service: URL, environmentId: string): EnvironmentConnection {
  const key = `${service.origin}|${environmentId}`;
  let connection = connections.get(key);
  if (!connection) {
    connection = relayConnection(service, environmentId);
    connections.set(key, connection);
  }
  return connection;
}

/**
 * Add via QR scan: create a connection for this computer using the environment public key verified against the QR fingerprint and replace the cache, so subsequent opens in this run use this key.
 */
export function pinnedRelayConnection(
  service: URL,
  environmentId: string,
  pin: string,
): EnvironmentConnection {
  const connection = relayConnection(service, environmentId, pin);
  connections.set(`${service.origin}|${environmentId}`, connection);
  return connection;
}

/** Drop cached connections (AccessSession, account JWT) and shared environment projection streams on sign-out. Device keys are kept so the next sign-in remains the same Trusted device. */
export function forgetRelayConnections(): void {
  resetEnvironmentProjectionStores();
  connections.clear();
}
