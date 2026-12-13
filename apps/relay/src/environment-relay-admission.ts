import {
  isEnvironmentKey,
  MAX_TUNNELS,
  RELAY_CHALLENGE,
  RELAY_STANDBY_CHALLENGE,
} from "@sigo/relay/contract";
import { findEnvironmentLinkState } from "@sigo/relay/server";

import { openDatabase } from "./database.ts";
import {
  connectionOf,
  ENVIRONMENT_LINK_HEADER,
  matchesLinkGeneration,
  PROOF_TIMEOUT_MS,
  randomNonce,
  type CompanionConnection,
  type Connection,
  type UpgradeResult,
} from "./environment-relay-connection.ts";
import { matchRoute } from "./routes.ts";

// Admission for the public Relay router: verifies the Environment link, challenges the Host daemon,
// enforces browser/tunnel capacity, and upgrades WebSocket pairs.

export interface AdmissionDeps {
  readonly db: D1Database;
  readonly storage: DurableObjectStorage;
  readonly connections: () => [WebSocket, Connection][];
  readonly hostDaemon: () => [WebSocket, CompanionConnection] | undefined;
  readonly upgrade: (connection: Connection, tags?: string[]) => UpgradeResult;
  readonly ctxGetWebSockets: (tag: string) => WebSocket[];
}

export async function admitEnvironmentRequest(
  request: Request,
  deps: AdmissionDeps,
): Promise<Response> {
  const route = matchRoute(new URL(request.url));
  if (!route) return new Response(null, { status: 404 });
  const link = await findEnvironmentLinkState(openDatabase(deps.db), route.id);
  if (
    !link ||
    link.unlinking ||
    (route.role !== "tunnel" && request.headers.get(ENVIRONMENT_LINK_HEADER) !== link.generation)
  ) {
    return new Response(null, { status: route.role === "browser" ? 403 : 404 });
  }
  const linkGeneration = link.generation;

  if (route.role === "companion" || route.role === "companion-standby") {
    const publicKey = new URL(request.url).searchParams.get("key");
    if (!isEnvironmentKey(publicKey) || publicKey !== link.publicKey)
      return new Response(null, { status: 409 });
    const standby = route.role === "companion-standby";
    if (
      standby &&
      deps
        .connections()
        .some(
          ([, connection]) =>
            connection.role === "standby" ||
            connection.role === "draining" ||
            (connection.role === "pending" && connection.standby),
        )
    )
      return new Response(null, { status: 409 });
    const nonce = randomNonce();
    const { server, response } = deps.upgrade({
      role: "pending",
      linkGeneration,
      environmentId: route.id,
      publicKey,
      nonce,
      challengedAt: Date.now(),
      ...(standby && { standby: true }),
    });
    server.send((standby ? RELAY_STANDBY_CHALLENGE : RELAY_CHALLENGE) + nonce);
    if ((await deps.storage.getAlarm()) === null)
      await deps.storage.setAlarm(Date.now() + PROOF_TIMEOUT_MS);
    return response;
  }

  const hostDaemon = deps.hostDaemon();
  if (!hostDaemon) return new Response(null, { status: 503 });
  const [hostDaemonSocket, { generation, linkGeneration: hostDaemonLink }] = hostDaemon;
  if (!matchesLinkGeneration(hostDaemonLink, linkGeneration))
    return new Response(null, { status: 503 });
  if (route.role === "browser") {
    const browsers = deps
      .connections()
      .filter(
        ([, connection]) => connection.role === "browser" && connection.generation === generation,
      );
    if (browsers.length >= MAX_TUNNELS) return new Response(null, { status: 429 });
    const tunnelId = crypto.randomUUID();
    const { server, response } = deps.upgrade(
      { role: "browser", generation, linkGeneration, tunnelId },
      [tunnelId],
    );
    try {
      hostDaemonSocket.send(tunnelId);
    } catch {
      server.close(1011, "Host daemon unavailable");
      return new Response(null, { status: 503 });
    }
    return response;
  }

  // Tunnel IDs are sent only to a challenged Host daemon; possessing one connects to the waiting browser, and traffic remains protected by the end-to-end handshake.
  if (route.role !== "tunnel") return new Response(null, { status: 404 });
  const { tunnelId } = route;
  const sockets = deps.ctxGetWebSockets(tunnelId);
  const waiting = sockets[0] ? connectionOf(sockets[0]) : undefined;
  if (
    sockets.length !== 1 ||
    waiting?.role !== "browser" ||
    !matchesLinkGeneration(waiting.linkGeneration, linkGeneration) ||
    (waiting.generation !== generation &&
      !deps
        .connections()
        .some(
          ([, connection]) =>
            connection.role === "draining" && connection.generation === waiting.generation,
        ))
  )
    return new Response(null, { status: 404 });
  return deps.upgrade(
    { role: "tunnel", generation: waiting.generation, linkGeneration, tunnelId },
    [tunnelId],
  ).response;
}
