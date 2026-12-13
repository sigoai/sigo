import {
  RELAY_WEBHOOK_ACK,
  RELAY_WEBHOOK_DRAIN,
} from "@sigo/cloud-environments/contract";
import {
  isRelayId,
  MAX_RELAY_LATENCY_MS,
  MAX_TUNNEL_FRAME,
  RELAY_LATENCY,
  RELAY_PROOF,
  RELAY_READY,
  RELAY_STANDBY_COMMIT,
  RELAY_STANDBY_READY,
} from "@sigo/relay/contract";
import { findEnvironmentLinkState, verifyHostDaemonChallenge } from "@sigo/relay/server";

import { openDatabase } from "./database.ts";
import {
  connectionOf,
  LAST_SEEN_KEY,
  matchesLinkGeneration,
  PROOF_TIMEOUT_MS,
  STANDBY_TIMEOUT_MS,
  type CompanionConnection,
  type Connection,
  type DrainingConnection,
  type PendingConnection,
  type StandbyConnection,
} from "./environment-relay-connection.ts";
import type { ActiveMailboxLink } from "./environment-relay-mailbox.ts";
import { settlePendingPreview, type PendingPreview } from "./environment-relay-preview.ts";

// Relay socket sessions: challenge answers, standby takeover, mailbox frames, tunnel forwarding, and cleanup.

export interface RelaySessionDeps {
  readonly ctx: DurableObjectState;
  readonly db: D1Database;
  readonly pendingPreviews: Map<string, PendingPreview>;
  readonly connections: () => [WebSocket, Connection][];
  readonly hostDaemon: () => [WebSocket, CompanionConnection] | undefined;
  readonly withAdmissionGate: <T>(operation: () => Promise<T>) => Promise<T>;
  readonly activeMailboxLink: (
    environmentId: string,
    accountId?: string,
    generation?: string,
  ) => Promise<ActiveMailboxLink | undefined>;
  readonly deliverPendingToHostDaemon: (
    socket: WebSocket,
    environmentId: string,
    accountId: string,
    generation: string,
  ) => Promise<void>;
  readonly acknowledgeWebhook: (
    environmentId: string,
    accountId: string,
    generation: string,
    deliveryId: string,
  ) => Promise<{ acknowledged: boolean; queuedCount: number } | undefined>;
}

export function closeGeneration(
  connections: () => [WebSocket, Connection][],
  generation: string,
  except: WebSocket,
) {
  for (const [peer, connection] of connections())
    if (peer !== except && "generation" in connection && connection.generation === generation)
      peer.close(1000, "Relay connection closed");
}

export function closeHostDaemon(
  connections: () => [WebSocket, Connection][],
  socket: WebSocket,
  connection: CompanionConnection | DrainingConnection,
) {
  socket.close(1012, "Host daemon reconnected");
  closeGeneration(connections, connection.generation, socket);
}

export async function handleRelayAlarm(ctx: DurableObjectState, connections: () => [WebSocket, Connection][]) {
  let nextExpiry = Infinity;
  for (const [socket, connection] of connections()) {
    if (connection.role !== "pending" && connection.role !== "standby") continue;
    const expiresAt =
      connection.role === "pending"
        ? connection.challengedAt + PROOF_TIMEOUT_MS
        : connection.expiresAt;
    if (Date.now() >= expiresAt) socket.close(1008, "Relay registration expired");
    else nextExpiry = Math.min(nextExpiry, expiresAt);
  }
  if (Number.isFinite(nextExpiry)) await ctx.storage.setAlarm(nextExpiry);
}

export async function handleRelaySocketMessage(
  deps: RelaySessionDeps,
  socket: WebSocket,
  message: ArrayBuffer | string,
) {
  const connection = connectionOf(socket);
  if (connection.role === "pending") {
    await answer(deps, socket, connection, message);
    return;
  }
  if (connection.role === "standby") {
    await commitStandby(deps, socket, connection, message);
    return;
  }
  if (
    (connection.role === "companion" || connection.role === "draining") &&
    settlePendingPreview(deps.pendingPreviews, socket, message)
  ) {
    return;
  }
  // A retiring connector still owns previously assigned requests and tunnels. It receives no new work.
  if (connection.role === "draining") return;
  if (connection.role === "companion") {
    if (typeof message === "string" && message.startsWith(RELAY_WEBHOOK_ACK)) {
      const deliveryId = message.slice(RELAY_WEBHOOK_ACK.length).trim();
      if (!isRelayId(deliveryId)) {
        socket.close(1008, "Invalid relay frame");
        return;
      }
      await withHostDaemonMailbox(deps, socket, connection, (environmentId, link) =>
        deps.acknowledgeWebhook(environmentId, link.accountId, link.generation, deliveryId),
      );
      return;
    }
    if (message === RELAY_WEBHOOK_DRAIN) {
      await withHostDaemonMailbox(deps, socket, connection, (environmentId, link) =>
        deps.deliverPendingToHostDaemon(socket, environmentId, link.accountId, link.generation),
      );
      return;
    }
    const latency =
      typeof message === "string" && message.startsWith(RELAY_LATENCY)
        ? Number(message.slice(RELAY_LATENCY.length))
        : Number.NaN;
    if (!Number.isInteger(latency) || latency < 0 || latency > MAX_RELAY_LATENCY_MS) {
      socket.close(1008, "Invalid relay frame");
      return;
    }
    socket.serializeAttachment({ ...connection, latencyMs: latency });
    return;
  }
  if (typeof message === "string" || !message.byteLength || message.byteLength > MAX_TUNNEL_FRAME) {
    socket.close(1008, "Invalid relay frame");
    return;
  }
  const peer = deps.ctx
    .getWebSockets(connection.tunnelId)
    .find((candidate) => candidate !== socket && candidate.readyState === WebSocket.OPEN);
  if (!peer) {
    socket.close(1011, "Tunnel peer unavailable");
    return;
  }
  try {
    peer.send(message);
  } catch {
    socket.close(1011, "Tunnel peer unavailable");
  }
}

function withHostDaemonMailbox(
  deps: RelaySessionDeps,
  socket: WebSocket,
  connection: CompanionConnection,
  operation: (
    environmentId: string,
    link: { accountId: string; generation: string },
  ) => Promise<unknown>,
) {
  return deps.withAdmissionGate(async () => {
    const environmentId = connection.environmentId ?? deps.ctx.id.name;
    if (!environmentId || deps.hostDaemon()?.[0] !== socket) return;
    const link = await deps.activeMailboxLink(environmentId);
    if (!link || !matchesLinkGeneration(connection.linkGeneration, link.generation)) return;
    await operation(environmentId, link);
  });
}

async function answer(
  deps: RelaySessionDeps,
  socket: WebSocket,
  connection: PendingConnection,
  message: ArrayBuffer | string,
) {
  const proven =
    typeof message === "string" &&
    message.startsWith(RELAY_PROOF) &&
    (await verifyHostDaemonChallenge({
      environmentId: connection.environmentId,
      publicKey: connection.publicKey,
      nonce: connection.nonce,
      proof: message.slice(RELAY_PROOF.length),
      standby: connection.standby,
    }));
  if (!proven) {
    socket.close(1008, "Invalid environment proof");
    return;
  }
  await deps.withAdmissionGate(async () => {
    const link = await findEnvironmentLinkState(
      openDatabase(deps.db),
      connection.environmentId,
    );
    if (socket.readyState !== WebSocket.OPEN || connectionOf(socket).role !== "pending") return;
    if (
      !link ||
      link.unlinking ||
      link.publicKey !== connection.publicKey ||
      Date.now() - connection.challengedAt >= PROOF_TIMEOUT_MS ||
      !matchesLinkGeneration(connection.linkGeneration, link.generation)
    ) {
      socket.close(1008, "Computer unlinked");
      return;
    }
    const now = Date.now();
    const latencyMs = now - connection.challengedAt;
    if (connection.standby) {
      socket.serializeAttachment({
        role: "standby",
        environmentId: connection.environmentId,
        publicKey: connection.publicKey,
        linkGeneration: link.generation,
        previousGeneration: deps.hostDaemon()?.[1].generation ?? null,
        latencyMs,
        expiresAt: now + STANDBY_TIMEOUT_MS,
      } satisfies Connection);
      socket.send(RELAY_STANDBY_READY);
      return;
    }
    // An ordinary reconnect supersedes the old connections and their tunnels.
    for (const [other, previous] of deps.connections())
      if (other !== socket && (previous.role === "companion" || previous.role === "draining"))
        closeHostDaemon(deps.connections, other, previous);
    socket.serializeAttachment({
      role: "companion",
      environmentId: connection.environmentId,
      generation: crypto.randomUUID(),
      linkGeneration: link.generation,
      latencyMs,
    } satisfies Connection);
    socket.send(RELAY_READY);
    await deps.ctx.storage.put(LAST_SEEN_KEY, Date.now());
    await deps.deliverPendingToHostDaemon(
      socket,
      connection.environmentId,
      link.accountId,
      link.generation,
    );
  });
}

async function commitStandby(
  deps: RelaySessionDeps,
  socket: WebSocket,
  connection: StandbyConnection,
  message: ArrayBuffer | string,
) {
  if (message !== RELAY_STANDBY_COMMIT) {
    socket.close(1008, "Invalid standby frame");
    return;
  }
  await deps.withAdmissionGate(async () => {
    const link = await deps.activeMailboxLink(
      connection.environmentId,
      undefined,
      connection.linkGeneration,
    );
    if (socket.readyState !== WebSocket.OPEN || connectionOf(socket).role !== "standby") return;
    const previous = deps.hostDaemon();
    if (
      !link ||
      link.publicKey !== connection.publicKey ||
      Date.now() >= connection.expiresAt ||
      (previous?.[1].generation ?? null) !== connection.previousGeneration
    ) {
      socket.close(1008, "Standby registration expired");
      return;
    }
    // A failed send must leave the serving registration unchanged. Nothing can interleave
    // between acknowledging the candidate and switching the attachments inside the gate.
    socket.send(RELAY_READY);
    if (previous) previous[0].serializeAttachment({ ...previous[1], role: "draining" });
    socket.serializeAttachment({
      role: "companion",
      environmentId: connection.environmentId,
      generation: crypto.randomUUID(),
      linkGeneration: link.generation,
      latencyMs: connection.latencyMs,
      ...(previous && { previousGeneration: previous[1].generation }),
    } satisfies Connection);
    await deps.ctx.storage.put(LAST_SEEN_KEY, Date.now());
    // The published worker requests a mailbox drain when its local Runtime has taken ownership.
  });
}

export async function releaseRelaySocket(deps: RelaySessionDeps, socket: WebSocket) {
  const connection = connectionOf(socket);
  if (connection.role === "pending" || connection.role === "standby") return;
  if (connection.role === "draining") {
    closeGeneration(deps.connections, connection.generation, socket);
    return;
  }
  if (connection.role === "companion") {
    await deps.withAdmissionGate(async () => {
      closeGeneration(deps.connections, connection.generation, socket);
      if (connection.previousGeneration && connection.environmentId && !deps.hostDaemon()) {
        const link = await deps.activeMailboxLink(
          connection.environmentId,
          undefined,
          connection.linkGeneration,
        );
        const previous = deps
          .connections()
          .find(
            ([, peer]) =>
              peer.role === "draining" && peer.generation === connection.previousGeneration,
          );
        if (
          link &&
          previous &&
          matchesLinkGeneration(previous[1].linkGeneration, link.generation)
        ) {
          previous[0].serializeAttachment({ ...previous[1], role: "companion" });
          await deps.deliverPendingToHostDaemon(
            previous[0],
            connection.environmentId,
            link.accountId,
            link.generation,
          );
        }
      }
      // If another registration took over, status still reports it as online.
      await deps.ctx.storage.put(LAST_SEEN_KEY, Date.now());
    });
    return;
  }
  for (const peer of deps.ctx.getWebSockets(connection.tunnelId))
    if (peer !== socket && peer.readyState === WebSocket.OPEN)
      peer.close(1000, "Relay connection closed");
}
