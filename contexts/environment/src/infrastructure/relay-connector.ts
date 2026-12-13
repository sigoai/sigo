import { request, type IncomingMessage } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

import { accessSessionCookie } from "@sigo/access/server";
import {
  joinBytes,
  MAX_RESPONSE_CHUNK,
  openHostDaemonChannel,
  TunnelSocket,
  waitForTunnel,
} from "@sigo/relay-tunnel";
import { createRelayDataCarrier } from "@sigo/relay/client";
import {
  hostDaemonChallengeMessage,
  isRelayId,
  MAX_RELAY_LATENCY_MS,
  MAX_RELAY_REQUEST_BODY,
  MAX_TUNNELS,
  relayEnvironmentPath,
  relaySocketUrl,
  relayV2EnvironmentPath,
  RELAY_CHALLENGE,
  RELAY_DIAL,
  RELAY_LATENCY,
  RELAY_PROOF,
  RELAY_PROTOCOL,
  RELAY_PROTOCOL_V2,
  RELAY_POOL,
  RELAY_READY,
  RELAY_STANDBY_CHALLENGE,
  RELAY_STANDBY_COMMIT,
  RELAY_STANDBY_READY,
  RELAY_V2_DIAL_LIMIT,
  RELAY_V2_DIAL_TIMEOUT_MS,
  RELAY_V2_POOL_SIZE,
  responseFrame,
  type StreamTunnelRoute,
  type TunnelRequest,
  type TunnelResponseHead,
  TUNNEL_HEARTBEAT_MS,
  TUNNEL_TIMEOUT_MS,
} from "@sigo/relay/contract";
import type { Carrier } from "@sigo/secure-channel";

import { publishEnvironmentChannelKeys } from "./relay-channel-keys.ts";
import { bridgeStreamTunnel } from "./relay-stream-bridge.ts";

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
  /**
   * Host daemon's local listener. `tunnelKey` is attached in `X-Sigo-Tunnel` on every forwarded request so Host daemon
   * recognizes it as the Trusted device path (sessions and proofs are verified by Access); direct local connections
   * only trust the Local owner (ADR-0014).
   */
  local: { port: number; origin: URL; tunnelKey: string };
  /** Accepts an assigned v2 carrier for its lifetime. Supplies the Host daemon's v2 capability. */
  acceptChannel?: (carrier: Carrier, signal: AbortSignal) => Promise<void>;
  /** Registered streaming tunnel routes bridged to local WebSocket channels (e.g. terminal data channel, Files channel). */
  streamRoutes?: readonly StreamTunnelRoute[] | undefined;
  /** Interval for tunnel keepalive heartbeats in ms (defaults to `TUNNEL_HEARTBEAT_MS`). */
  heartbeatMs?: number | undefined;
  /** Max concurrent tunnels served by this connector (defaults to `MAX_TUNNELS`). */
  maxTunnels?: number | undefined;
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
const decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * Parse a tunnel request. Returns `too_large` if the body exceeds the limit so the tunnel responds with 413
 * (matching the local listener and desktop protocol); throws on any other malformed request to close the tunnel.
 */
function readRequest(plaintext: Uint8Array<ArrayBuffer>): TunnelRequest | "too_large" {
  const raw: unknown = JSON.parse(decoder.decode(plaintext));
  if (
    typeof raw !== "object" ||
    !raw ||
    !("path" in raw) ||
    typeof raw.path !== "string" ||
    // Up to three lowercase path segments (e.g. `/api/account/link/status`, `/api/access/devices/revoke`):
    // Local owner-only endpoints must still reach Host daemon so it returns 403 `owner_only` by identity rather than dropping in the tunnel.
    !/^\/api\/[a-z]+(?:\/[a-z]+){0,2}$/.test(raw.path) ||
    !("body" in raw) ||
    typeof raw.body !== "string" ||
    !("session" in raw) ||
    (raw.session !== null && typeof raw.session !== "string")
  )
    throw new Error("Invalid environment API request.");
  if (Buffer.byteLength(raw.body) > MAX_RELAY_REQUEST_BODY) return "too_large";
  return { path: raw.path, body: raw.body, session: raw.session };
}

function requestLocalApi(
  local: RelayConnectorOptions["local"],
  { path, body }: Pick<TunnelRequest, "path" | "body">,
  cookie: string | undefined,
  signal: AbortSignal,
) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const call = request(
      {
        hostname: "127.0.0.1",
        port: local.port,
        method: "POST",
        path,
        signal,
        headers: {
          Host: local.origin.host,
          Origin: local.origin.origin,
          "X-Sigo-Tunnel": local.tunnelKey,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          ...(cookie && { Cookie: cookie }),
        },
      },
      resolve,
    );
    call.on("error", reject);
    call.end(body);
  });
}

function encodeBase64Url(bytes: ArrayBuffer) {
  return Buffer.from(bytes).toString("base64url");
}

/** Answer Relay's challenge with the Environment private key (ECDSA P-256, SHA-256; WebCrypto outputs P1363). */
async function answerChallenge(
  environmentId: string,
  nonce: string,
  signingKey: CryptoKey,
  standby: boolean,
  version: 1 | 2,
): Promise<string> {
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    signingKey,
    encoder.encode(hostDaemonChallengeMessage(environmentId, nonce, standby, version)),
  );
  return RELAY_PROOF + encodeBase64Url(signature);
}

const HEARTBEAT_MS = 10_000;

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

/**
 * Host daemon outbound connector to Relay: answers the challenge with the Environment private key (replacing shared
 * connector secrets), reports round-trip latency on heartbeats, and opens an end-to-end encrypted tunnel per Relay
 * tunnel ID. Automatically reconnects with backoff after Relay disconnects or restarts, or when discovery fails.
 */
async function runRelayTransport(
  options: RelayConnectorOptions,
  signal: AbortSignal,
): Promise<void> {
  const { environmentId, identity, local } = options;
  const heartbeatMs = options.heartbeatMs ?? TUNNEL_HEARTBEAT_MS;
  const maxTunnels = options.maxTunnels ?? MAX_TUNNELS;
  const streamRoutes = new Map<string, StreamTunnelRoute>();
  for (const route of options.streamRoutes ?? []) {
    if (streamRoutes.has(route.path))
      throw new Error(`Duplicate stream tunnel route path: ${route.path}`);
    streamRoutes.set(route.path, route);
  }
  const path = relayEnvironmentPath(environmentId);
  const v2Path = relayV2EnvironmentPath(environmentId);
  const accessCookie = accessSessionCookie(local.origin);
  const protocols = [RELAY_PROTOCOL];
  let backoff = 500;
  let v1Origin: string | undefined;

  async function serveChannel(
    relay: URL,
    ticket: string,
    owner: AbortSignal,
    acceptChannel: NonNullable<RelayConnectorOptions["acceptChannel"]>,
    pooled: boolean,
  ) {
    const url = relaySocketUrl(relay, v2Path + "/data");
    url.searchParams.set("ticket", ticket);
    const socket = new WebSocket(url, RELAY_PROTOCOL_V2);
    const disconnected = new AbortController();
    const connected = AbortSignal.any([disconnected.signal, owner]);
    const { carrier, paired } = createRelayDataCarrier(socket, connected);
    carrier.onClose(() => disconnected.abort());
    try {
      const setup = AbortSignal.any([
        connected,
        AbortSignal.timeout(pooled ? TUNNEL_TIMEOUT_MS : RELAY_V2_DIAL_TIMEOUT_MS),
      ]);
      await waitForTunnel(socket, setup);
      await waitForRegistration(paired, pooled ? connected : setup);
      connected.throwIfAborted();
      await waitForRegistration(acceptChannel(carrier, connected), connected);
    } finally {
      carrier.close();
      disconnected.abort();
    }
  }

  async function serveTunnel(relay: URL, id: string, owner: AbortSignal) {
    const socket = new WebSocket(relaySocketUrl(relay, path + "/tunnel/" + id), protocols);
    const disconnected = new AbortController();
    socket.addEventListener("close", () => disconnected.abort(), {
      once: true,
    });
    const connected = AbortSignal.any([disconnected.signal, owner]);
    const tunnel = new TunnelSocket(socket, connected);
    const handshake = AbortSignal.any([connected, AbortSignal.timeout(TUNNEL_TIMEOUT_MS)]);
    try {
      await waitForTunnel(socket, handshake);
      const channel = await openHostDaemonChannel(environmentId, identity.signingKey);
      await tunnel.send(channel.greeting, handshake);
      const {
        request: plaintext,
        encrypt,
        open: openFollowUp,
      } = await channel.accept(await tunnel.read(handshake));

      let sending = Promise.resolve();
      function send(kind: number, content: Uint8Array<ArrayBuffer> = new Uint8Array()) {
        sending = sending.then(async () => {
          await tunnel.send(await encrypt(joinBytes(Uint8Array.of(kind), content)), connected);
        });
        return sending;
      }

      const apiRequest = readRequest(plaintext);
      if (apiRequest === "too_large") {
        const header: TunnelResponseHead = { status: 413, contentType: "application/json" };
        await send(responseFrame.headers, encoder.encode(JSON.stringify(header)));
        await send(
          responseFrame.data,
          encoder.encode(JSON.stringify({ error: "payload_too_large" })),
        );
        await send(responseFrame.end);
        return;
      }
      const cookie = accessCookie.forRequest(apiRequest.session);
      const streamRoute = streamRoutes.get(apiRequest.path);
      if (streamRoute) {
        // Registered streaming channel (ADR-0028, ADR-0038): bridge to the local WebSocket channel until either side closes.
        const heartbeat = setInterval(() => {
          void send(responseFrame.heartbeat).catch(() => disconnected.abort());
        }, heartbeatMs);
        try {
          await bridgeStreamTunnel({
            route: streamRoute,
            local,
            proof: apiRequest.body,
            cookie,
            signal: connected,
            send,
            followUps: (async function* () {
              while (!connected.aborted) yield await openFollowUp(await tunnel.read(connected));
            })(),
          });
        } finally {
          clearInterval(heartbeat);
        }
        return;
      }
      const reply = await requestLocalApi(local, apiRequest, cookie, connected);
      if (!reply.statusCode) throw new Error("Missing local response status.");
      const session = accessCookie.update(reply.headers["set-cookie"]?.[0]);
      const header: TunnelResponseHead = {
        status: reply.statusCode,
        contentType: reply.headers["content-type"] ?? "application/json",
        ...(session !== undefined && { session }),
      };
      await send(responseFrame.headers, encoder.encode(JSON.stringify(header)));

      // Regular endpoints have no follow-up requests (only registered stream routes use them, above); any extra client message closes the tunnel as a protocol error.
      void tunnel
        .read(connected)
        .then(() => disconnected.abort())
        .catch(() => disconnected.abort());

      // Keep proving the data path is reachable while idle. All frames share the sequence counter.
      const heartbeat = setInterval(() => {
        void send(responseFrame.heartbeat).catch(() => disconnected.abort());
      }, heartbeatMs);
      try {
        for await (const chunk of reply) {
          if (!Buffer.isBuffer(chunk)) throw new Error("Invalid local response.");
          for (let offset = 0; offset < chunk.length; offset += MAX_RESPONSE_CHUNK) {
            const bytes = Uint8Array.from(chunk.subarray(offset, offset + MAX_RESPONSE_CHUNK));
            await send(responseFrame.data, bytes);
          }
        }
      } finally {
        clearInterval(heartbeat);
      }
      await send(responseFrame.end);
    } finally {
      tunnel.close();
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
    const acceptChannel = options.acceptChannel;
    const version = acceptChannel && v1Origin !== relay.origin ? 2 : 1;
    v1Origin = undefined;
    const registration = relaySocketUrl(
      relay,
      version === 2 ? v2Path + "/host" : path + (standby ? "/companion-standby" : "/companion"),
    );
    registration.searchParams.set("key", identity.publicKey);
    if (version === 2 && standby) registration.searchParams.set("standby", "1");
    const socket = new WebSocket(registration, version === 2 ? RELAY_PROTOCOL_V2 : protocols);
    const disconnected = new AbortController();
    const connected = AbortSignal.any([disconnected.signal, signal]);
    const tunnels = new Set<string>();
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
            version,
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
      if (
        version === 2 &&
        acceptChannel &&
        (data.startsWith(RELAY_POOL) || data.startsWith(RELAY_DIAL))
      ) {
        const pooled = data.startsWith(RELAY_POOL);
        const ticket = data.slice((pooled ? RELAY_POOL : RELAY_DIAL).length);
        if (
          !isRelayId(ticket) ||
          channels.has(ticket) ||
          channels.size >= MAX_TUNNELS + RELAY_V2_POOL_SIZE + RELAY_V2_DIAL_LIMIT
        )
          return;
        channels.add(ticket);
        void serveChannel(relay, ticket, connected, acceptChannel, pooled)
          .catch(() => undefined)
          .finally(() => channels.delete(ticket));
        return;
      }
      if (
        options.onControlFrame?.(data, (frame) => {
          if (socket.readyState === WebSocket.OPEN) socket.send(frame);
        })
      ) {
        return;
      }
      if (!isRelayId(data) || tunnels.has(data) || tunnels.size >= maxTunnels) return;
      tunnels.add(data);
      void serveTunnel(relay, data, connected)
        .catch(() => undefined)
        .finally(() => tunnels.delete(data));
    });
    // `accepted` rejects if the connection drops before `ready`; attach a handler early to avoid unhandled rejections.
    accepted.promise.catch(() => undefined);
    prepared.promise.catch(() => undefined);
    try {
      const handshake = AbortSignal.any([connected, AbortSignal.timeout(TUNNEL_TIMEOUT_MS)]);
      await waitForTunnel(socket, handshake);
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
    if (version === 2 && !standbyReady && !ready && !signal.aborted) {
      // Older Relay deployments have no v2 route. Probe after the failed upgrade
      // so a working v2 registration needs only the WebSocket challenge.
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(TUNNEL_TIMEOUT_MS)]);
      const probe = await fetch(new URL(v2Path + "/host", relay), { signal: timeout }).catch(
        () => undefined,
      );
      if (probe?.status === 404) {
        v1Origin = relay.origin;
        continue;
      }
    }
    // A failed candidate must never reconnect as an ordinary registration before publication.
    if (standby && !standby.isPublished()) return;
    await delay(backoff, undefined, { signal }).catch(() => undefined);
    backoff = Math.min(backoff * 2, 8000);
  }
}
