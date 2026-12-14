import { setTimeout as delay } from "node:timers/promises";

import { createRelayDataCarrier } from "@sigo/relay/client";
import {
  hostDaemonChallengeMessage,
  isRelayId,
  MAX_RELAY_LATENCY_MS,
  MAX_RELAY_CHANNELS,
  relaySocketUrl,
  relayV2EnvironmentPath,
  RELAY_CHALLENGE,
  RELAY_DIAL,
  RELAY_LATENCY,
  RELAY_PROOF,
  RELAY_PROTOCOL_V2,
  RELAY_POOL,
  RELAY_READY,
  RELAY_STANDBY_CHALLENGE,
  RELAY_STANDBY_COMMIT,
  RELAY_STANDBY_READY,
  RELAY_V2_DIAL_LIMIT,
  RELAY_V2_DIAL_TIMEOUT_MS,
  RELAY_V2_POOL_SIZE,
} from "@sigo/relay/contract";
import type { Carrier } from "@sigo/secure-channel";

import { publishEnvironmentChannelKeys } from "./relay-channel-keys.ts";

export interface RelayConnectorOptions {
  /**
   * Relay origin, resolved before every (re)connect from the linked Service's discovery document (ADR-0040) so a moved
   * Relay is picked up after a disconnect. A rejection counts as a failed attempt and retries with backoff.
   */
  relay: (signal: AbortSignal) => Promise<URL>;
  environmentId: string;
  identity: { publicKey: string; signingKey: CryptoKey };
  /** Service origin (API) and shared persistent state for publishing the channel key certificate. */
  channelKeyPublication?: {
    service: URL;
    directory: string;
    /** Standby connectors wait for the supervisor to publish the replacement. */
    promoted?: Promise<void>;
  };
  /** Accepts a Secure channel carrier for its lifetime. */
  acceptChannel: (carrier: Carrier, signal: AbortSignal) => Promise<void>;
  /** Authenticate a replacement without routing traffic until its supervisor commits the handoff. */
  standby?:
    | {
        onPrepared(commit: () => void, connected: AbortSignal): void;
        isPublished(): boolean;
      }
    | undefined;
  /** Reports a Relay control connection after authentication. The signal aborts when that connection ends. */
  onReady?: ((send: (frame: string) => void, connected: AbortSignal) => void) | undefined;
  /** Optional hook for non-tunnel control frames (such as `webhook:deliver ` sealed mailbox frames). Return true if handled. */
  onControlFrame?: ((frame: string, send: (frame: string) => void) => boolean) | undefined;
}

const encoder = new TextEncoder();
function encodeBase64Url(bytes: ArrayBuffer) {
  return Buffer.from(bytes).toString("base64url");
}

/** Answer Relay's challenge with the Environment private key (ECDSA P-256, SHA-256; WebCrypto outputs P1363). */
async function answerChallenge(
  environmentId: string,
  nonce: string,
  signingKey: CryptoKey,
  standby: boolean,
): Promise<string> {
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    signingKey,
    encoder.encode(hostDaemonChallengeMessage(environmentId, nonce, standby)),
  );
  return RELAY_PROOF + encodeBase64Url(signature);
}

const HEARTBEAT_MS = 10_000;
const REGISTRATION_TIMEOUT_MS = 10_000;
const IDLE_CARRIER_TIMEOUT_MS = 10_000;

function ignore() {
  // Placeholder: overwritten synchronously by the Promise executor.
}

/** Wait for Relay to confirm the challenge: resolves on `ready`, rejects on connection close. */
function deferred() {
  let resolve: () => void = ignore;
  let reject: (reason: Error) => void = ignore;
  const promise = new Promise<void>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function waitForOpen(socket: WebSocket, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const listening = new AbortController();
    const cleanup = () => {
      listening.abort();
      signal.removeEventListener("abort", fail);
    };
    function fail() {
      cleanup();
      reject(signal.reason ?? new Error("Could not open the Relay carrier."));
    }
    if (socket.readyState === WebSocket.OPEN) {
      resolve();
      return;
    }
    if (signal.aborted) {
      fail();
      return;
    }
    signal.addEventListener("abort", fail, { once: true });
    socket.addEventListener("close", fail, { signal: listening.signal });
    socket.addEventListener("error", fail, { signal: listening.signal });
    socket.addEventListener(
      "open",
      () => {
        cleanup();
        resolve();
      },
      { signal: listening.signal },
    );
  });
}

async function waitForRegistration(completion: Promise<void>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await Promise.race([
    completion,
    new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }),
  ]);
}

export async function runRelayConnector(
  options: RelayConnectorOptions,
  signal: AbortSignal,
): Promise<void> {
  const publication = options.channelKeyPublication;
  if (!publication) return runRelayTransport(options, signal);
  const finished = new AbortController();
  const publishing = AbortSignal.any([signal, finished.signal]);
  const transport = runRelayTransport(options, signal).finally(() => finished.abort());
  const start = publication.promoted
    ? waitForRegistration(publication.promoted, publishing)
    : Promise.resolve();
  const keys = start.then(
    () =>
      publishEnvironmentChannelKeys(
        {
          service: publication.service,
          directory: publication.directory,
          environmentId: options.environmentId,
          identity: options.identity,
        },
        publishing,
      ),
    () => undefined,
  );
  await Promise.all([transport, keys]);
}

/** Maintains the authenticated Relay registration and accepts allocated Secure channel carriers. */
async function runRelayTransport(
  options: RelayConnectorOptions,
  signal: AbortSignal,
): Promise<void> {
  const { environmentId, identity, acceptChannel } = options;
  const path = relayV2EnvironmentPath(environmentId);
  let backoff = 500;

  async function serveChannel(relay: URL, ticket: string, owner: AbortSignal, pooled: boolean) {
    const url = relaySocketUrl(relay, path + "/data");
    url.searchParams.set("ticket", ticket);
    const socket = new WebSocket(url, RELAY_PROTOCOL_V2);
    const disconnected = new AbortController();
    const connected = AbortSignal.any([disconnected.signal, owner]);
    const { carrier, paired } = createRelayDataCarrier(socket, connected);
    carrier.onClose(() => disconnected.abort());
    try {
      const setup = AbortSignal.any([
        connected,
        AbortSignal.timeout(pooled ? IDLE_CARRIER_TIMEOUT_MS : RELAY_V2_DIAL_TIMEOUT_MS),
      ]);
      await waitForOpen(socket, setup);
      await waitForRegistration(paired, pooled ? connected : setup);
      connected.throwIfAborted();
      await waitForRegistration(acceptChannel(carrier, connected), connected);
    } finally {
      carrier.close();
      disconnected.abort();
    }
  }

  while (!signal.aborted) {
    const standby = options.standby && !options.standby.isPublished() ? options.standby : undefined;
    let relay: URL;
    try {
      relay = await options.relay(signal);
    } catch {
      if (standby) return;
      // Discovery failed (Service unreachable or invalid metadata): retry with the same backoff as a dropped connection.
      await delay(backoff, undefined, { signal }).catch(() => undefined);
      backoff = Math.min(backoff * 2, 8000);
      continue;
    }
    const registration = relaySocketUrl(relay, path + "/host");
    registration.searchParams.set("key", identity.publicKey);
    if (standby) registration.searchParams.set("standby", "1");
    const socket = new WebSocket(registration, RELAY_PROTOCOL_V2);
    const disconnected = new AbortController();
    const connected = AbortSignal.any([disconnected.signal, signal]);
    const channels = new Set<string>();
    let ready = false;
    let standbyReady = false;
    let commitRequested = false;
    const prepared = deferred();
    const accepted = deferred();
    let pingSentAt: number | undefined;
    let lastPong = Date.now();
    socket.addEventListener(
      "close",
      () => {
        disconnected.abort();
        if (standby) prepared.reject(new Error("Relay closed the standby connection."));
        accepted.reject(new Error("Relay closed the connection."));
      },
      { once: true },
    );
    socket.addEventListener("error", () => disconnected.abort(), {
      once: true,
    });
    socket.addEventListener("message", ({ data }) => {
      if (typeof data !== "string" || connected.aborted) return;
      if (!ready) {
        const challenge = standby ? RELAY_STANDBY_CHALLENGE : RELAY_CHALLENGE;
        if (data.startsWith(challenge))
          void answerChallenge(
            environmentId,
            data.slice(challenge.length),
            identity.signingKey,
            standby !== undefined,
          )
            .then((proof) => {
              if (!connected.aborted && socket.readyState === WebSocket.OPEN) socket.send(proof);
            })
            .catch(() => disconnected.abort());
        else if (standby && data === RELAY_STANDBY_READY && !standbyReady) {
          standbyReady = true;
          prepared.resolve();
          standby.onPrepared(() => {
            if (connected.aborted || socket.readyState !== WebSocket.OPEN || commitRequested)
              throw new Error("Relay standby connection cannot commit.");
            commitRequested = true;
            socket.send(RELAY_STANDBY_COMMIT);
          }, connected);
        } else if (data === RELAY_READY && (!standby || commitRequested)) {
          ready = true;
          accepted.resolve();
          options.onReady?.((frame) => {
            if (socket.readyState === WebSocket.OPEN) socket.send(frame);
          }, connected);
        }
        return;
      }
      if (data === "pong") {
        lastPong = Date.now();
        if (pingSentAt !== undefined) {
          const latency = Math.min(
            Math.round(performance.now() - pingSentAt),
            MAX_RELAY_LATENCY_MS,
          );
          pingSentAt = undefined;
          socket.send(RELAY_LATENCY + latency);
        }
        return;
      }
      if (data.startsWith(RELAY_POOL) || data.startsWith(RELAY_DIAL)) {
        const pooled = data.startsWith(RELAY_POOL);
        const ticket = data.slice((pooled ? RELAY_POOL : RELAY_DIAL).length);
        if (
          !isRelayId(ticket) ||
          channels.has(ticket) ||
          channels.size >= MAX_RELAY_CHANNELS + RELAY_V2_POOL_SIZE + RELAY_V2_DIAL_LIMIT
        )
          return;
        channels.add(ticket);
        void serveChannel(relay, ticket, connected, pooled)
          .catch(() => undefined)
          .finally(() => channels.delete(ticket));
        return;
      }
      options.onControlFrame?.(data, (frame) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(frame);
      });
    });
    // `accepted` rejects if the connection drops before `ready`; attach a handler early to avoid unhandled rejections.
    accepted.promise.catch(() => undefined);
    prepared.promise.catch(() => undefined);
    try {
      const handshake = AbortSignal.any([connected, AbortSignal.timeout(REGISTRATION_TIMEOUT_MS)]);
      if (standby) await waitForRegistration(prepared.promise, handshake);
      const commitDeadline = standby
        ? AbortSignal.any([connected, AbortSignal.timeout(30_000)])
        : handshake;
      await waitForRegistration(accepted.promise, commitDeadline);
      backoff = 500;
      lastPong = Date.now();
      while (!connected.aborted) {
        if (Date.now() - lastPong > 3 * HEARTBEAT_MS || socket.readyState !== WebSocket.OPEN) break;
        pingSentAt = performance.now();
        socket.send("ping");
        await delay(HEARTBEAT_MS, undefined, { signal: connected });
      }
    } catch {
      // Relay reconnection is independent of Host daemon's local listener.
    } finally {
      disconnected.abort();
      socket.close();
    }
    // A failed candidate must never reconnect as an ordinary registration before publication.
    if (standby && !standby.isPublished()) return;
    await delay(backoff, undefined, { signal }).catch(() => undefined);
    backoff = Math.min(backoff * 2, 8000);
  }
}
