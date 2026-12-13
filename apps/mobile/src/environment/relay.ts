import { MOBILE_APP_ORIGIN } from "@sigo/accounts/contract";
import {
  CONVERSATIONS_CHANNEL_PATH,
  MAX_CONVERSATIONS_MESSAGE_BYTES,
} from "@sigo/conversations/contract";
import { environmentProtocolSession, readEnvironmentHello } from "@sigo/environment/client";
import {
  ENVIRONMENT_HELLO_PATH,
  ENVIRONMENT_STREAM_PATH,
  environmentHello,
} from "@sigo/environment/contract";
import { FILES_CHANNEL_PATH, MAX_FILES_FRAME_BYTES } from "@sigo/files/contract";
import {
  markPhase,
  openStreamThroughRelay,
  requestThroughRelay,
  type RelayTunnelTarget,
} from "@sigo/relay/client";
import { remoteEnvironmentKey } from "@sigo/state";
import {
  MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
  TERMINAL_RECORDS_PATH,
} from "@sigo/terminals/contract";

import app from "../../app.json";
import { accountApi } from "../account/account-api.ts";
import { readServiceRelay } from "../account/service-relay.ts";
import { forgetConversationsClients } from "../conversations-channel.ts";
import { forgetFilesClients } from "../files-channel.ts";
import { authorizeMobileEnvironment, mobileAccess } from "../security/access-scopes.ts";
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
  enrollment = false,
): EnvironmentConnection {
  let pin: Promise<string> | undefined =
    knownPin === undefined ? undefined : Promise.resolve(knownPin);
  let credential: { value: Promise<string>; issuedAt: number } | undefined;
  const scope = `relay:${service.origin}|${environmentId}`;
  const access = mobileAccess.lease({
    origin: service.origin,
    environmentId: enrollment ? "" : environmentId,
  });
  access.signal.addEventListener(
    "abort",
    () => {
      pin = undefined;
      credential = undefined;
    },
    { once: true },
  );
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
    signal.throwIfAborted();
    return {
      relay,
      environmentId,
      pin: environmentPin,
      credential: token,
      openSocket: countRelayTraffic(path, openSocket),
      ...(__DEV__ &&
        path === ENVIRONMENT_STREAM_PATH && {
          onPhase: (phase) => markPhase(environmentId, phase),
        }),
    };
  }

  const protocol = environmentProtocolSession(
    environmentHello(app.expo.version),
    async (hello, signal) => {
      const response = await requestThroughRelay(
        await target(ENVIRONMENT_HELLO_PATH, signal),
        { path: ENVIRONMENT_HELLO_PATH, body: JSON.stringify(hello), session: null },
        signal,
      );
      try {
        return await readEnvironmentHello(response.head.status, response.body);
      } finally {
        response.close();
      }
    },
    access.signal,
  );

  return sessionConnection({
    id: remoteEnvironmentKey({ origin: service.origin, environmentId }),
    access,
    transport: {
      async request(path, payload, session, signal, beforeSend) {
        await protocol.ready(signal);
        const response = await requestThroughRelay(
          await target(path, signal),
          { path, body: JSON.stringify(payload), session },
          signal,
          beforeSend,
        ).catch((error: unknown) => {
          if (!signal.aborted) protocol.reset();
          throw error;
        });
        if (response.head.status === 503) protocol.reset();
        const body =
          path === ENVIRONMENT_STREAM_PATH && response.head.status === 200
            ? (async function* () {
                try {
                  yield* response.body;
                } finally {
                  if (!signal.aborted) protocol.reset();
                }
              })()
            : response.body;
        return { ...response, body, status: response.head.status, session: response.head.session };
      },
      async openRecords(proof, session, signal, channel = "terminal") {
        await protocol.ready(signal);
        const route =
          channel === "conversations"
            ? {
                path: CONVERSATIONS_CHANNEL_PATH,
                maxMessageBytes: MAX_CONVERSATIONS_MESSAGE_BYTES,
                downstreamFraming: "message" as const,
              }
            : channel === "files"
              ? {
                  path: FILES_CHANNEL_PATH,
                  maxMessageBytes: MAX_FILES_FRAME_BYTES,
                  downstreamFraming: "message" as const,
                }
              : {
                  path: TERMINAL_RECORDS_PATH,
                  maxMessageBytes: MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
                };
        return openStreamThroughRelay(
          await target(route.path, signal),
          { ...route, body: proof, session },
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
  if (
    !connection ||
    (connection.access?.signal.aborted &&
      !mobileAccess.isClosed({ origin: service.origin, environmentId }))
  ) {
    connection = relayConnection(service, environmentId);
    connections.set(key, connection);
  }
  return connection;
}

/** A user-requested reconnect verifies the restored device before reopening cached access. */
export async function reconnectMobileEnvironment(service: URL, environmentId: string) {
  const current = relayConnectionFor(service, environmentId);
  const signal = AbortSignal.timeout(10_000);
  if (!current.access?.signal.aborted) {
    await current.join(signal);
    return current;
  }
  const verification = relayConnection(service, environmentId, undefined, true);
  await verification.join(signal);
  verification.access?.signal.throwIfAborted();
  await authorizeMobileEnvironment({ origin: service.origin, environmentId });
  verification.access?.signal.throwIfAborted();
  return relayConnectionFor(service, environmentId);
}

/**
 * Create an isolated enrollment connection using the public key verified against the QR fingerprint.
 */
export function pinnedRelayConnection(
  service: URL,
  environmentId: string,
  pin: string,
): EnvironmentConnection {
  return relayConnection(service, environmentId, pin, true);
}

/** Drop cached connections (AccessSession, account JWT) and shared environment projection streams on sign-out. Device keys are kept so the next sign-in remains the same Trusted device. */
export function forgetRelayConnections(): void {
  resetEnvironmentProjectionStores();
  forgetConversationsClients();
  forgetFilesClients();
  connections.clear();
}
