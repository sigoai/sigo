import {
  previewProxyResponseSchema,
  RELAY_PREVIEW_RESPONSE,
  RELAY_WEBHOOK_ACK,
  RELAY_WEBHOOK_DRAIN,
} from "@sigo/cloud-environments/contract";
import {
  isRelayId,
  MAX_RELAY_LATENCY_MS,
  RELAY_LATENCY,
  RELAY_PROOF,
  RELAY_READY,
  RELAY_STANDBY_COMMIT,
  RELAY_STANDBY_READY,
} from "@sigo/relay/contract";
import { verifyHostDaemonChallenge } from "@sigo/relay/server";

import { EnvironmentRelayControl } from "./environment-relay-control.ts";
import { V2_HOST_TAG } from "./environment-relay-state.ts";
import {
  PROOF_TIMEOUT_MS,
  STANDBY_TIMEOUT_MS,
  LAST_SEEN_KEY,
  INCOMPATIBLE_LINK_KEY,
  type Connection,
  connectionOf,
  retiredConnection,
} from "./environment-relay-state.ts";
export { RELAY_ACCOUNT_HEADER } from "./environment-relay-state.ts";
export class EnvironmentRelay extends EnvironmentRelayControl {
  async webSocketMessage(socket: WebSocket, message: ArrayBuffer | string) {
    const connection = connectionOf(socket);
    if (retiredConnection(connection)) {
      if (connection.role === "companion" && connection.environmentId)
        await this.links.initialize(connection.environmentId);
      this.retireLegacyConnections(this.links.current());
      return;
    }
    if (
      connection.role === "v2-pool" ||
      connection.role === "v2-paired" ||
      connection.role === "v2-closed"
    ) {
      if (
        connection.role === "v2-paired" &&
        (this.links.isFenced(connection.linkGeneration) ||
          !this.ctx.getWebSockets(V2_HOST_TAG).some((host) => {
            const registration = connectionOf(host);
            return (
              host.readyState === WebSocket.OPEN &&
              (registration.role === "companion" || registration.role === "draining") &&
              registration.generation === connection.generation
            );
          }))
      ) {
        socket.close(1008, "Relay registration closed");
        return;
      }
      this.v2.message(socket, connection, message);
      return;
    }
    if (connection.role === "pending") {
      await this.answer(socket, connection, message);
      return;
    }
    if (connection.role === "standby") {
      await this.commitStandby(socket, connection, message);
      return;
    }
    if (
      (connection.role === "companion" || connection.role === "draining") &&
      typeof message === "string" &&
      message.startsWith(RELAY_PREVIEW_RESPONSE)
    ) {
      const rawJson = message.slice(RELAY_PREVIEW_RESPONSE.length);
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawJson);
      } catch {
        return;
      }
      const parsed = previewProxyResponseSchema.safeParse(parsedJson);
      if (!parsed.success) return;
      const pending = this.pendingPreviews.get(parsed.data.requestId);
      if (pending?.socket !== socket) return;
      pending.finish(parsed.data);
      return;
    }
    // A retiring connector still owns previously assigned requests. It receives no new work.
    if (connection.role === "draining") return;
    if (connection.role === "companion") {
      if (typeof message === "string" && message.startsWith(RELAY_WEBHOOK_ACK)) {
        const deliveryId = message.slice(RELAY_WEBHOOK_ACK.length).trim();
        if (!isRelayId(deliveryId)) {
          socket.close(1008, "Invalid relay frame");
          return;
        }
        await this.withHostDaemonMailbox(socket, connection, (environmentId, link) =>
          this.acknowledgeWebhook(environmentId, link.accountId, link.generation, deliveryId),
        );
        return;
      }
      if (message === RELAY_WEBHOOK_DRAIN) {
        await this.withHostDaemonMailbox(socket, connection, (environmentId, link) =>
          this.deliverPendingToHostDaemon(socket, environmentId, link.accountId, link.generation),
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
      socket.serializeAttachment({
        ...connection,
        latencyMs: latency,
      });
      return;
    }
  }
  private async withHostDaemonMailbox(
    socket: WebSocket,
    connection: Extract<
      Connection,
      {
        role: "companion";
      }
    >,
    operation: (
      environmentId: string,
      link: {
        accountId: string;
        generation: string;
      },
    ) => Promise<unknown>,
  ) {
    return this.withMailboxQueue(async () => {
      const environmentId = connection.environmentId ?? this.ctx.id.name;
      if (!environmentId || this.hostDaemon()?.[0] !== socket) return;
      const link = await this.activeMailboxLink(environmentId);
      if (
        !link ||
        this.hostDaemon()?.[0] !== socket ||
        connection.linkGeneration !== link.generation
      )
        return;
      await operation(environmentId, link);
    });
  }
  private async answer(
    socket: WebSocket,
    connection: Extract<
      Connection,
      {
        role: "pending";
      }
    >,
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
    const { environmentId } = connection;
    const link = this.links.current();
    if (socket.readyState !== WebSocket.OPEN || connectionOf(socket).role !== "pending") return;
    const previousGeneration = this.hostDaemon()?.[1].generation ?? null;
    const now = Date.now();
    if (
      !link ||
      this.links.isFenced(link.generation) ||
      link.publicKey !== connection.publicKey ||
      now - connection.challengedAt >= PROOF_TIMEOUT_MS ||
      connection.linkGeneration !== link.generation ||
      (connection.previousGeneration !== undefined &&
        connection.previousGeneration !== previousGeneration)
    ) {
      socket.close(1008, "Relay registration expired");
      return;
    }
    const latencyMs = now - connection.challengedAt;
    if (connection.standby) {
      const expiresAt = now + STANDBY_TIMEOUT_MS;
      socket.serializeAttachment({
        role: "standby",
        environmentId,
        publicKey: connection.publicKey,
        linkGeneration: link.generation,
        previousGeneration,
        latencyMs,
        expiresAt,
        version: 2,
      } satisfies Connection);
      socket.send(RELAY_STANDBY_READY);
      await this.scheduleAlarm(expiresAt);
      return;
    }
    socket.send(RELAY_READY);
    for (const [other, previous] of this.connections())
      if (other !== socket && (previous.role === "companion" || previous.role === "draining"))
        this.closeHostDaemon(other, previous);
    socket.serializeAttachment({
      role: "companion",
      environmentId,
      generation: crypto.randomUUID(),
      linkGeneration: link.generation,
      latencyMs,
      version: 2,
    } satisfies Connection);
    this.ctx.storage.kv.delete(INCOMPATIBLE_LINK_KEY);
    this.ctx.storage.kv.put(LAST_SEEN_KEY, now);
    await this.v2.refillPool();
    await this.withMailboxQueue(() =>
      this.deliverPendingToHostDaemon(socket, environmentId, link.accountId, link.generation),
    );
  }
  private async commitStandby(
    socket: WebSocket,
    connection: Extract<
      Connection,
      {
        role: "standby";
      }
    >,
    message: ArrayBuffer | string,
  ) {
    if (message !== RELAY_STANDBY_COMMIT) {
      socket.close(1008, "Invalid standby frame");
      return;
    }
    const { environmentId } = connection;
    const link = this.links.current();
    if (socket.readyState !== WebSocket.OPEN || connectionOf(socket).role !== "standby") return;
    const previous = this.hostDaemon();
    if (
      !link ||
      this.links.isFenced(link.generation) ||
      link.generation !== connection.linkGeneration ||
      link.publicKey !== connection.publicKey ||
      Date.now() >= connection.expiresAt ||
      (previous?.[1].generation ?? null) !== connection.previousGeneration
    ) {
      socket.close(1008, "Standby registration expired");
      return;
    }
    // Sending the acknowledgement and switching the attachments form one admission commit.
    socket.send(RELAY_READY);
    if (previous) {
      previous[0].serializeAttachment({
        ...previous[1],
        role: "draining",
      });
      this.v2.retire(previous[1].generation, "relay_overloaded");
    }
    socket.serializeAttachment({
      role: "companion",
      environmentId,
      generation: crypto.randomUUID(),
      linkGeneration: link.generation,
      latencyMs: connection.latencyMs,
      ...(previous && {
        previousGeneration: previous[1].generation,
      }),
      version: 2,
    } satisfies Connection);
    this.ctx.storage.kv.put(LAST_SEEN_KEY, Date.now());
    this.ctx.storage.kv.delete(INCOMPATIBLE_LINK_KEY);
    // The published worker requests a mailbox drain when its local Runtime has taken ownership.
    await this.v2.refillPool();
  }
  private closeHostDaemon(
    socket: WebSocket,
    connection: Extract<
      Connection,
      {
        role: "companion" | "draining";
      }
    >,
  ) {
    socket.close(1012, "Host daemon reconnected");
    this.closeGeneration(connection.generation);
  }
  private closeGeneration(generation: string) {
    this.v2.retire(generation, "environment_offline");
  }
  async alarm() {
    let nextExpiry = Infinity;
    for (const [socket, connection] of this.connections()) {
      if (connection.role !== "pending" && connection.role !== "standby") continue;
      const expiresAt =
        connection.role === "pending"
          ? connection.challengedAt + PROOF_TIMEOUT_MS
          : connection.expiresAt;
      if (Date.now() >= expiresAt) socket.close(1008, "Relay registration expired");
      else nextExpiry = Math.min(nextExpiry, expiresAt);
    }
    if (Number.isFinite(nextExpiry)) await this.scheduleAlarm(nextExpiry);
    await this.v2.refillPool();
  }
  async webSocketClose(socket: WebSocket) {
    await this.release(socket);
    if (socket.readyState !== WebSocket.CLOSED) socket.close(1000, "Relay connection closed");
  }
  async webSocketError(socket: WebSocket) {
    if (socket.readyState !== WebSocket.CLOSED) socket.close(1011, "Relay connection failed");
    await this.release(socket);
  }
  private async release(socket: WebSocket) {
    const connection = connectionOf(socket);
    if (retiredConnection(connection)) return;
    if (
      connection.role === "v2-pool" ||
      connection.role === "v2-paired" ||
      connection.role === "v2-closed"
    ) {
      await this.v2.release(socket, connection);
      return;
    }
    if (connection.role === "pending" || connection.role === "standby") return;
    // A draining Host can still answer its requests until its socket closes.
    for (const pending of this.pendingPreviews.values()) {
      if (pending.socket === socket) pending.finish(null);
    }
    if (connection.role === "draining") {
      this.closeGeneration(connection.generation);
      return;
    }
    if (connection.role === "companion") {
      this.closeGeneration(connection.generation);
      const { environmentId, previousGeneration } = connection;
      this.ctx.storage.kv.put(LAST_SEEN_KEY, Date.now());
      if (previousGeneration && environmentId && !this.hostDaemon()) {
        const link = this.links.current();
        const previous = this.connections().find(
          ([, peer]) => peer.role === "draining" && peer.generation === previousGeneration,
        );
        if (
          link &&
          !this.links.isFenced(link.generation) &&
          !this.hostDaemon() &&
          previous?.[1].role === "draining" &&
          previous[1].version === 2 &&
          previous[1].linkGeneration === link.generation
        ) {
          previous[0].serializeAttachment({
            ...previous[1],
            role: "companion",
          });
          await this.v2.refillPool();
          await this.withMailboxQueue(() =>
            this.deliverPendingToHostDaemon(
              previous[0],
              environmentId,
              link.accountId,
              link.generation,
            ),
          );
        }
      }
      return;
    }
  }
}
