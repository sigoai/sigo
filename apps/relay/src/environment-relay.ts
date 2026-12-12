import {
  previewProxyResponseSchema,
  RELAY_PREVIEW_REQUEST,
  RELAY_PREVIEW_RESPONSE,
  RELAY_WEBHOOK_ACK,
  RELAY_WEBHOOK_DELIVER,
  RELAY_WEBHOOK_DRAIN,
  type PreviewProxyRequest,
  type PreviewProxyResponse,
  type SealedWebhookDelivery,
} from "@sigo/cloud-environments/contract";
import { webhookRoutes } from "@sigo/cloud-environments/schema";
import { SealedWebhookMailbox } from "@sigo/cloud-environments/server";
import {
  isEnvironmentKey,
  isRelayId,
  MAX_RELAY_LATENCY_MS,
  MAX_TUNNEL_FRAME,
  MAX_TUNNELS,
  RELAY_CHALLENGE,
  RELAY_LATENCY,
  RELAY_PROOF,
  RELAY_PROTOCOL,
  RELAY_READY,
  RELAY_STANDBY_CHALLENGE,
  RELAY_STANDBY_COMMIT,
  RELAY_STANDBY_READY,
  type EnvironmentStatus,
} from "@sigo/relay/contract";
import { findEnvironmentLinkState, verifyHostDaemonChallenge } from "@sigo/relay/server";
import { openDurableObjectSqliteStore, type DurableObjectSqliteStorage } from "@sigo/sqlite-store";
import { DurableObject } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { openDatabase } from "./database.ts";
import { matchRoute } from "./routes.ts";

/** Generation authorized by the public router. The router overwrites external values for browser and Host daemon. */
export const ENVIRONMENT_LINK_HEADER = "X-Sigo-Environment-Link";

/** Connections that do not answer the challenge within this deadline are closed. */
const PROOF_TIMEOUT_MS = 10_000;
const STANDBY_TIMEOUT_MS = 30_000;
const LAST_SEEN_KEY = "lastSeenAt";

const hostDaemonConnection = z.object({
  environmentId: z.string().optional(),
  linkGeneration: z.string().optional(),
  generation: z.string(),
  latencyMs: z.number(),
});

// WebSocket attachments persist across hibernation; narrow them with the schema on wakeup instead of asserting.
const connectionSchema = z.discriminatedUnion("role", [
  z.object({
    role: z.literal("pending"),
    linkGeneration: z.string().optional(),
    environmentId: z.string(),
    publicKey: z.string(),
    nonce: z.string(),
    challengedAt: z.number(),
    standby: z.literal(true).optional(),
  }),
  hostDaemonConnection.extend({
    // Keep the legacy role so hibernating sockets can wake after a Relay deployment.
    role: z.literal("companion"),
    previousGeneration: z.string().optional(),
  }),
  hostDaemonConnection.extend({ role: z.literal("draining") }),
  z.object({
    role: z.literal("standby"),
    environmentId: z.string(),
    publicKey: z.string(),
    linkGeneration: z.string(),
    previousGeneration: z.string().nullable(),
    latencyMs: z.number(),
    expiresAt: z.number(),
  }),
  z.object({
    role: z.enum(["browser", "tunnel"]),
    linkGeneration: z.string().optional(),
    generation: z.string(),
    tunnelId: z.string(),
  }),
]);
type Connection = z.infer<typeof connectionSchema>;

function connectionOf(socket: WebSocket): Connection {
  return connectionSchema.parse(socket.deserializeAttachment());
}

function matchesLinkGeneration(socketGeneration: string | undefined, current: string): boolean {
  return (
    socketGeneration === current ||
    (socketGeneration === undefined && current.startsWith("legacy-"))
  );
}

function randomNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function adaptStorage(storage: DurableObjectStorage): DurableObjectSqliteStorage {
  return {
    sql: {
      exec(query, ...bindings) {
        return storage.sql.exec(query, ...bindings);
      },
    },
    transactionSync<T>(closure: () => T): T {
      return storage.transactionSync(closure);
    },
  };
}

/**
 * One DO per Environment: holds the Host daemon connection, browser tunnels, online status,
 * and the zero-knowledge `SealedWebhookMailbox` (X25519 ciphertext only, never plaintext).
 * Authorization (whether the Environment is registered, key matches, and Account owns it) is checked by the Worker against D1;
 * proof that the Host daemon holds the registered key happens here via challenge-response.
 */
export class EnvironmentRelay extends DurableObject<{ DB: D1Database }> {
  private mailboxInstance: SealedWebhookMailbox | null = null;
  private readonly pendingPreviews = new Map<
    string,
    {
      readonly resolve: (value: PreviewProxyResponse | null) => void;
      readonly timer: ReturnType<typeof setTimeout>;
      readonly socket: WebSocket;
    }
  >();

  constructor(ctx: DurableObjectState, env: { DB: D1Database }) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  private mailbox(): SealedWebhookMailbox {
    if (!this.mailboxInstance) {
      this.mailboxInstance = new SealedWebhookMailbox(
        openDurableObjectSqliteStore(adaptStorage(this.ctx.storage)),
      );
    }
    return this.mailboxInstance;
  }

  private connections(): [WebSocket, Connection][] {
    return this.ctx
      .getWebSockets()
      .filter((socket) => socket.readyState === WebSocket.OPEN)
      .map((socket) => [socket, connectionOf(socket)]);
  }

  private async withAdmissionGate<T>(operation: () => Promise<T>): Promise<T> {
    const result = await this.ctx.blockConcurrencyWhile(async () => {
      try {
        return { ok: true, value: await operation() } as const;
      } catch (error) {
        // A thrown gate callback resets the object and would also drop unrelated sockets.
        return { ok: false, error } as const;
      }
    });
    if (!result.ok) throw result.error;
    return result.value;
  }

  private hostDaemon(): [WebSocket, Extract<Connection, { role: "companion" }>] | undefined {
    for (const [socket, connection] of this.connections())
      if (connection.role === "companion") return [socket, connection];
  }

  private upgrade(connection: Connection, tags: string[] = []) {
    const [client, server] = Object.values(new WebSocketPair());
    if (!client || !server) throw new Error("WebSocket pair unavailable.");
    this.ctx.acceptWebSocket(server, tags);
    server.serializeAttachment(connection);
    return {
      server,
      response: new Response(null, {
        status: 101,
        webSocket: client,
        headers: { "Sec-WebSocket-Protocol": RELAY_PROTOCOL },
      }),
    };
  }

  private async mailboxScope(environmentId: string, accountId: string) {
    const entries = this.mailbox().entries();
    const legacyRoutes = entries.some((entry) => entry.accountId === null)
      ? await openDatabase(this.env.DB)
          .select({ routeId: webhookRoutes.routeId, createdAt: webhookRoutes.createdAt })
          .from(webhookRoutes)
          .where(
            and(
              eq(webhookRoutes.accountId, accountId),
              eq(webhookRoutes.environmentId, environmentId),
            ),
          )
      : [];
    const createdAt = new Map(
      legacyRoutes.map((route) => [route.routeId, route.createdAt.getTime()]),
    );
    const eligible = entries.filter(({ accountId: storedOwner, routeId, receivedAt }) =>
      storedOwner === null
        ? (createdAt.get(routeId) ?? Infinity) < receivedAt
        : storedOwner === accountId,
    );
    return { entries, eligible };
  }

  private async activeMailboxLink(environmentId: string, accountId?: string, generation?: string) {
    const link = await findEnvironmentLinkState(openDatabase(this.env.DB), environmentId);
    if (
      !link ||
      link.unlinking ||
      (accountId !== undefined && link.accountId !== accountId) ||
      (generation !== undefined && link.generation !== generation)
    )
      return;
    return link;
  }

  private async deliverPendingToHostDaemon(
    socket: WebSocket,
    environmentId: string,
    accountId: string,
    generation: string,
  ): Promise<void> {
    const { eligible } = await this.mailboxScope(environmentId, accountId);
    if (!(await this.activeMailboxLink(environmentId, accountId, generation))) return;
    const deliveries = this.mailbox().deliveries(
      eligible.slice(0, 100).map(({ deliveryId }) => deliveryId),
    );
    for (const delivery of deliveries) {
      try {
        socket.send(RELAY_WEBHOOK_DELIVER + JSON.stringify(delivery));
      } catch {
        // Host daemon socket closed mid-flush; remaining deliveries stay queued for next connect.
        break;
      }
    }
  }

  async status(): Promise<EnvironmentStatus> {
    const hostDaemon = this.hostDaemon();
    const lastSeenAt = (await this.ctx.storage.get<number>(LAST_SEEN_KEY)) ?? null;
    return hostDaemon
      ? { online: true, latencyMs: hostDaemon[1].latencyMs, lastSeenAt: Date.now() }
      : { online: false, latencyMs: null, lastSeenAt };
  }

  /** Closing a pending link and admitting sockets share the DO's concurrency gate. */
  disconnectLink(environmentId: string, generation: string): Promise<void> {
    return this.withAdmissionGate(async () => {
      const link = await findEnvironmentLinkState(openDatabase(this.env.DB), environmentId);
      const closeLegacy = !link || (link.unlinking && link.generation === generation);
      for (const [socket, connection] of this.connections()) {
        // Sockets from before this rollout have no link generation.
        if (
          connection.linkGeneration === generation ||
          (!connection.linkGeneration && closeLegacy)
        ) {
          socket.close(1008, "Computer unlinked");
        }
      }
    });
  }

  /** Queues an X25519-sealed webhook delivery and immediately pushes it if Host daemon is online. */
  enqueueWebhook(
    environmentId: string,
    accountId: string,
    generation: string,
    delivery: SealedWebhookDelivery,
  ): Promise<{ queuedCount: number; deliveredLive: boolean } | undefined> {
    return this.withAdmissionGate(async () => {
      if (!(await this.activeMailboxLink(environmentId, accountId, generation))) return;
      const { entries, eligible } = await this.mailboxScope(environmentId, accountId);
      const eligibleEntries = new Set(eligible);
      const isolated = entries.find((entry) => !eligibleEntries.has(entry));
      if (!(await this.activeMailboxLink(environmentId, accountId, generation))) return;
      this.mailbox().enqueue(delivery, accountId, isolated?.deliveryId);
      const queuedCount = eligible.some(({ deliveryId }) => deliveryId === delivery.deliveryId)
        ? eligible.length
        : eligible.length + 1;
      const hostDaemon = this.hostDaemon();
      let deliveredLive = false;
      if (hostDaemon && matchesLinkGeneration(hostDaemon[1].linkGeneration, generation)) {
        try {
          hostDaemon[0].send(RELAY_WEBHOOK_DELIVER + JSON.stringify(delivery));
          deliveredLive = true;
        } catch {
          // Leave queued in mailbox until Host daemon reconnects and drains.
        }
      }
      return { queuedCount, deliveredLive };
    });
  }

  listPendingWebhooks(
    environmentId: string,
    accountId: string,
    generation: string,
  ): Promise<{ queuedCount: number; deliveries: SealedWebhookDelivery[] } | undefined> {
    return this.withAdmissionGate(async () => {
      if (!(await this.activeMailboxLink(environmentId, accountId, generation))) return;
      const { eligible } = await this.mailboxScope(environmentId, accountId);
      if (!(await this.activeMailboxLink(environmentId, accountId, generation))) return;
      return {
        queuedCount: eligible.length,
        deliveries: this.mailbox().deliveries(
          eligible.slice(0, 100).map(({ deliveryId }) => deliveryId),
        ),
      };
    });
  }

  ackWebhook(
    environmentId: string,
    accountId: string,
    generation: string,
    deliveryId: string,
  ): Promise<{ acknowledged: boolean; queuedCount: number } | undefined> {
    return this.withAdmissionGate(async () => {
      if (!(await this.activeMailboxLink(environmentId, accountId, generation))) return;
      return this.acknowledgeWebhook(environmentId, accountId, generation, deliveryId);
    });
  }

  private async acknowledgeWebhook(
    environmentId: string,
    accountId: string,
    generation: string,
    deliveryId: string,
  ) {
    const { eligible } = await this.mailboxScope(environmentId, accountId);
    if (!(await this.activeMailboxLink(environmentId, accountId, generation))) return;
    const allowed = eligible.some((entry) => entry.deliveryId === deliveryId);
    const acknowledged = allowed && this.mailbox().acknowledge(deliveryId).acknowledged;
    return { acknowledged, queuedCount: eligible.length - Number(acknowledged) };
  }

  async queuedWebhookCount(environmentId: string, accountId: string): Promise<number> {
    if (!(await this.activeMailboxLink(environmentId, accountId))) return 0;
    const { eligible } = await this.mailboxScope(environmentId, accountId);
    return eligible.length;
  }

  async purgeRouteWebhooks(routeId: string): Promise<number> {
    return this.mailbox().purgeRoute(routeId);
  }

  /** Forward an authenticated Live Preview HTTP request over the active Host daemon control socket. */
  async proxyPreview(
    input: Omit<PreviewProxyRequest, "requestId">,
  ): Promise<PreviewProxyResponse | null> {
    const hostDaemon = this.hostDaemon();
    if (!hostDaemon) return null;
    const requestId = crypto.randomUUID();
    const payload: PreviewProxyRequest = {
      requestId,
      method: input.method,
      path: input.path,
      ...(input.cookie !== undefined && { cookie: input.cookie }),
      ...(input.accept !== undefined && { accept: input.accept }),
    };

    return new Promise<PreviewProxyResponse | null>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingPreviews.delete(requestId);
        resolve(null);
      }, 15_000);
      this.pendingPreviews.set(requestId, { resolve, timer, socket: hostDaemon[0] });
      try {
        hostDaemon[0].send(RELAY_PREVIEW_REQUEST + JSON.stringify(payload));
      } catch {
        clearTimeout(timer);
        this.pendingPreviews.delete(requestId);
        resolve(null);
      }
    });
  }

  fetch(request: Request): Promise<Response> {
    return this.withAdmissionGate(() => this.admit(request));
  }

  private async admit(request: Request): Promise<Response> {
    const route = matchRoute(new URL(request.url));
    if (!route) return new Response(null, { status: 404 });
    const link = await findEnvironmentLinkState(openDatabase(this.env.DB), route.id);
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
        this.connections().some(
          ([, connection]) =>
            connection.role === "standby" ||
            connection.role === "draining" ||
            (connection.role === "pending" && connection.standby),
        )
      )
        return new Response(null, { status: 409 });
      const nonce = randomNonce();
      const { server, response } = this.upgrade({
        role: "pending",
        linkGeneration,
        environmentId: route.id,
        publicKey,
        nonce,
        challengedAt: Date.now(),
        ...(standby && { standby: true }),
      });
      server.send((standby ? RELAY_STANDBY_CHALLENGE : RELAY_CHALLENGE) + nonce);
      if ((await this.ctx.storage.getAlarm()) === null)
        await this.ctx.storage.setAlarm(Date.now() + PROOF_TIMEOUT_MS);
      return response;
    }

    const hostDaemon = this.hostDaemon();
    if (!hostDaemon) return new Response(null, { status: 503 });
    const [hostDaemonSocket, { generation, linkGeneration: hostDaemonLink }] = hostDaemon;
    if (!matchesLinkGeneration(hostDaemonLink, linkGeneration))
      return new Response(null, { status: 503 });
    if (route.role === "browser") {
      const browsers = this.connections().filter(
        ([, connection]) => connection.role === "browser" && connection.generation === generation,
      );
      if (browsers.length >= MAX_TUNNELS) return new Response(null, { status: 429 });
      const tunnelId = crypto.randomUUID();
      const { server, response } = this.upgrade(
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
    const sockets = this.ctx
      .getWebSockets(tunnelId)
      .filter((socket) => socket.readyState === WebSocket.OPEN);
    const waiting = sockets[0] ? connectionOf(sockets[0]) : undefined;
    if (
      sockets.length !== 1 ||
      waiting?.role !== "browser" ||
      !matchesLinkGeneration(waiting.linkGeneration, linkGeneration) ||
      (waiting.generation !== generation &&
        !this.connections().some(
          ([, connection]) =>
            connection.role === "draining" && connection.generation === waiting.generation,
        ))
    )
      return new Response(null, { status: 404 });
    return this.upgrade(
      { role: "tunnel", generation: waiting.generation, linkGeneration, tunnelId },
      [tunnelId],
    ).response;
  }

  async webSocketMessage(socket: WebSocket, message: ArrayBuffer | string) {
    const connection = connectionOf(socket);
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
      clearTimeout(pending.timer);
      this.pendingPreviews.delete(parsed.data.requestId);
      pending.resolve(parsed.data);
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
      socket.serializeAttachment({ ...connection, latencyMs: latency });
      return;
    }
    if (
      typeof message === "string" ||
      !message.byteLength ||
      message.byteLength > MAX_TUNNEL_FRAME
    ) {
      socket.close(1008, "Invalid relay frame");
      return;
    }
    const peer = this.ctx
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

  private withHostDaemonMailbox(
    socket: WebSocket,
    connection: Extract<Connection, { role: "companion" }>,
    operation: (
      environmentId: string,
      link: { accountId: string; generation: string },
    ) => Promise<unknown>,
  ) {
    return this.withAdmissionGate(async () => {
      const environmentId = connection.environmentId ?? this.ctx.id.name;
      if (!environmentId || this.hostDaemon()?.[0] !== socket) return;
      const link = await this.activeMailboxLink(environmentId);
      if (!link || !matchesLinkGeneration(connection.linkGeneration, link.generation)) return;
      await operation(environmentId, link);
    });
  }

  private async answer(
    socket: WebSocket,
    connection: Extract<Connection, { role: "pending" }>,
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
    await this.withAdmissionGate(async () => {
      const link = await findEnvironmentLinkState(
        openDatabase(this.env.DB),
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
          previousGeneration: this.hostDaemon()?.[1].generation ?? null,
          latencyMs,
          expiresAt: now + STANDBY_TIMEOUT_MS,
        } satisfies Connection);
        socket.send(RELAY_STANDBY_READY);
        return;
      }
      // An ordinary reconnect supersedes the old connections and their tunnels.
      for (const [other, previous] of this.connections())
        if (other !== socket && (previous.role === "companion" || previous.role === "draining"))
          this.closeHostDaemon(other, previous);
      socket.serializeAttachment({
        role: "companion",
        environmentId: connection.environmentId,
        generation: crypto.randomUUID(),
        linkGeneration: link.generation,
        latencyMs,
      } satisfies Connection);
      socket.send(RELAY_READY);
      await this.ctx.storage.put(LAST_SEEN_KEY, Date.now());
      await this.deliverPendingToHostDaemon(
        socket,
        connection.environmentId,
        link.accountId,
        link.generation,
      );
    });
  }

  private async commitStandby(
    socket: WebSocket,
    connection: Extract<Connection, { role: "standby" }>,
    message: ArrayBuffer | string,
  ) {
    if (message !== RELAY_STANDBY_COMMIT) {
      socket.close(1008, "Invalid standby frame");
      return;
    }
    await this.withAdmissionGate(async () => {
      const link = await this.activeMailboxLink(
        connection.environmentId,
        undefined,
        connection.linkGeneration,
      );
      if (socket.readyState !== WebSocket.OPEN || connectionOf(socket).role !== "standby") return;
      const previous = this.hostDaemon();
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
      await this.ctx.storage.put(LAST_SEEN_KEY, Date.now());
      // The published worker requests a mailbox drain when its local Runtime has taken ownership.
    });
  }

  private closeHostDaemon(
    socket: WebSocket,
    connection: Extract<Connection, { role: "companion" | "draining" }>,
  ) {
    socket.close(1012, "Host daemon reconnected");
    this.closeGeneration(connection.generation, socket);
  }

  private closeGeneration(generation: string, except: WebSocket) {
    for (const [peer, connection] of this.connections())
      if (peer !== except && "generation" in connection && connection.generation === generation)
        peer.close(1000, "Relay connection closed");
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
    if (Number.isFinite(nextExpiry)) await this.ctx.storage.setAlarm(nextExpiry);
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
    if (connection.role === "pending" || connection.role === "standby") return;
    if (connection.role === "draining") {
      this.closeGeneration(connection.generation, socket);
      return;
    }
    if (connection.role === "companion") {
      await this.withAdmissionGate(async () => {
        this.closeGeneration(connection.generation, socket);
        if (connection.previousGeneration && connection.environmentId && !this.hostDaemon()) {
          const link = await this.activeMailboxLink(
            connection.environmentId,
            undefined,
            connection.linkGeneration,
          );
          const previous = this.connections().find(
            ([, peer]) =>
              peer.role === "draining" && peer.generation === connection.previousGeneration,
          );
          if (
            link &&
            previous &&
            matchesLinkGeneration(previous[1].linkGeneration, link.generation)
          ) {
            previous[0].serializeAttachment({ ...previous[1], role: "companion" });
            await this.deliverPendingToHostDaemon(
              previous[0],
              connection.environmentId,
              link.accountId,
              link.generation,
            );
          }
        }
        // If another registration took over, status still reports it as online.
        await this.ctx.storage.put(LAST_SEEN_KEY, Date.now());
      });
      return;
    }
    for (const peer of this.ctx.getWebSockets(connection.tunnelId))
      if (peer !== socket && peer.readyState === WebSocket.OPEN)
        peer.close(1000, "Relay connection closed");
  }
}
