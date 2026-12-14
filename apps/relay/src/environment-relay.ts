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
  environmentLinkGenerationSchema,
  isEnvironmentKey,
  isRelayId,
  MAX_RELAY_LATENCY_MS,
  MAX_RELAY_CHANNELS,
  RELAY_CHALLENGE,
  RELAY_LATENCY,
  RELAY_PROOF,
  RELAY_PROTOCOL_V2,
  RELAY_READY,
  RELAY_STANDBY_CHALLENGE,
  RELAY_STANDBY_COMMIT,
  RELAY_STANDBY_READY,
  type EnvironmentStatus,
  type RelayLink,
} from "@sigo/relay/contract";
import { findEnvironmentLinkState, verifyHostDaemonChallenge } from "@sigo/relay/server";
import { openDurableObjectSqliteStore, type DurableObjectSqliteStorage } from "@sigo/sqlite-store";
import { DurableObject } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { openDatabase } from "./database.ts";
import { LinkFence } from "./link-fence.ts";
import {
  closedV2Socket,
  idleHostSocket,
  pairedSocket,
  relayV2HostState,
  RelayV2Sockets,
} from "./relay-v2-sockets.ts";
import { matchRoute } from "./routes.ts";

export const RELAY_ACCOUNT_HEADER = "X-Sigo-Relay-Account";

/** Connections that do not answer the challenge within this deadline are closed. */
const PROOF_TIMEOUT_MS = 10_000;
const STANDBY_TIMEOUT_MS = 30_000;
const LAST_SEEN_KEY = "lastSeenAt";
const INCOMPATIBLE_LINK_KEY = "incompatibleLinkGeneration";
const V2_HOST_TAG = "relay-v2-host";

const hostDaemonConnection = z.object({
  environmentId: z.string().optional(),
  linkGeneration: z.string().optional(),
  generation: z.string(),
  latencyMs: z.number(),
  ...relayV2HostState,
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
    version: z.literal(2).optional(),
    previousGeneration: z.string().nullable().optional(),
  }),
  hostDaemonConnection.extend({
    // The deployment preserves authenticated hibernating Host registrations.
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
    version: z.literal(2).optional(),
  }),
  z.object({
    // Existing attachments are read only so the cutover can close them.
    role: z.enum(["browser", "tunnel"]),
    linkGeneration: z.string().optional(),
  }),
  idleHostSocket,
  pairedSocket,
  closedV2Socket,
]);
type Connection = z.infer<typeof connectionSchema>;

function connectionOf(socket: WebSocket): Connection {
  return connectionSchema.parse(socket.deserializeAttachment());
}

function retiredConnection(connection: Connection): boolean {
  switch (connection.role) {
    case "browser":
    case "tunnel":
      return true;
    case "pending":
    case "standby":
    case "companion":
    case "draining":
      return connection.version !== 2;
    default:
      return false;
  }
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
 * One DO per Environment: holds the Host daemon connection, Secure channel carriers, online status,
 * and the zero-knowledge `SealedWebhookMailbox` (X25519 ciphertext only, never plaintext).
 * Authorization (whether the Environment is registered, key matches, and Account owns it) is checked by the Worker against D1;
 * proof that the Host daemon holds the registered key happens here via challenge-response.
 */
export class EnvironmentRelay extends DurableObject<{ DB: D1Database }> {
  private readonly links: LinkFence;
  private readonly v2: RelayV2Sockets;
  private mailboxQueue = Promise.resolve();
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
    this.links = new LinkFence(ctx.storage, env.DB);
    this.v2 = new RelayV2Sockets(
      ctx,
      () => {
        const host = this.hostDaemon();
        if (!host || !host[1].linkGeneration) return;
        const { linkGeneration } = host[1];
        if (this.links.isFenced(linkGeneration)) return;
        return [host[0], { ...host[1], linkGeneration, version: 2 }];
      },
      (deadline) => this.scheduleAlarm(deadline),
    );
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

  private withMailboxQueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mailboxQueue.then(operation);
    this.mailboxQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private connections(): [WebSocket, Connection][] {
    return this.ctx
      .getWebSockets()
      .filter((socket) => socket.readyState === WebSocket.OPEN)
      .map((socket) => [socket, connectionOf(socket)]);
  }

  private async scheduleAlarm(deadline: number): Promise<void> {
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || deadline < alarm) await this.ctx.storage.setAlarm(deadline);
  }

  private hostDaemon(): [WebSocket, Extract<Connection, { role: "companion" }>] | undefined {
    for (const [socket, connection] of this.connections())
      if (connection.role === "companion" && connection.version === 2) return [socket, connection];
  }

  private upgrade(connection: Connection) {
    const [client, server] = Object.values(new WebSocketPair());
    if (!client || !server) throw new Error("WebSocket pair unavailable.");
    this.ctx.acceptWebSocket(server, [V2_HOST_TAG]);
    server.serializeAttachment(connection);
    return {
      server,
      response: new Response(null, {
        status: 101,
        webSocket: client,
        headers: { "Sec-WebSocket-Protocol": RELAY_PROTOCOL_V2 },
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
      this.links.isFenced(link.generation) ||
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
    if (!this.mailbox().entries().length) return;
    const { eligible } = await this.mailboxScope(environmentId, accountId);
    const link = this.links.current();
    if (
      !link ||
      link.accountId !== accountId ||
      link.generation !== generation ||
      this.links.isFenced(generation) ||
      this.hostDaemon()?.[0] !== socket
    )
      return;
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

  async publishLink(link: RelayLink): Promise<boolean> {
    const applied = this.links.publish(link);
    await this.ctx.storage.sync();
    return applied;
  }

  /** Close admission before the API marks the link unlinking in D1. */
  async fenceLink(generation: string): Promise<void> {
    this.fenceGeneration(generation, true);
    this.v2.unlink(generation);
    await this.ctx.storage.sync();
  }

  private fenceGeneration(generation: string, admissionClosed = false) {
    if (!environmentLinkGenerationSchema.safeParse(generation).success)
      throw new Error("Invalid Relay link generation.");
    this.links.fence(generation, admissionClosed);
  }

  async disconnectLink(_environmentId: string, generation: string): Promise<void> {
    this.fenceGeneration(generation);
    this.v2.unlink(generation);
    if (this.ctx.storage.kv.get<string>(INCOMPATIBLE_LINK_KEY) === generation)
      this.ctx.storage.kv.delete(INCOMPATIBLE_LINK_KEY);
    for (const [socket, connection] of this.connections()) {
      if (connection.role !== "v2-closed" && connection.linkGeneration === generation)
        socket.close(1008, "Computer unlinked");
    }
    await this.ctx.storage.sync();
  }

  /** Queues an X25519-sealed webhook delivery and immediately pushes it if Host daemon is online. */
  async enqueueWebhook(
    environmentId: string,
    accountId: string,
    generation: string,
    delivery: SealedWebhookDelivery,
  ): Promise<{ queuedCount: number; deliveredLive: boolean } | undefined> {
    return this.withMailboxQueue(async () => {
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
      if (hostDaemon?.[1].linkGeneration === generation) {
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

  async listPendingWebhooks(
    environmentId: string,
    accountId: string,
    generation: string,
  ): Promise<{ queuedCount: number; deliveries: SealedWebhookDelivery[] } | undefined> {
    return this.withMailboxQueue(async () => {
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

  async ackWebhook(
    environmentId: string,
    accountId: string,
    generation: string,
    deliveryId: string,
  ): Promise<{ acknowledged: boolean; queuedCount: number } | undefined> {
    return this.withMailboxQueue(async () => {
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

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const route = matchRoute(url);
    if (!route) return new Response(null, { status: 404 });
    await this.links.initialize(route.id);
    const link = this.links.current();
    this.retireLegacyConnections(link);
    if (route.role === "client") {
      if (!link || request.headers.get(RELAY_ACCOUNT_HEADER) !== link.accountId)
        return new Response(null, { status: 403 });
      const incompatible =
        this.ctx.storage.kv.get<string>(INCOMPATIBLE_LINK_KEY) === link.generation;
      return this.v2.admitClient(
        link.generation,
        incompatible ? "environment_update_required" : "environment_offline",
        request.signal,
      );
    }
    if (!link) return new Response(null, { status: 404 });
    if (route.role === "data")
      return this.v2.claim(url.searchParams.get("ticket"), link.generation);
    return this.challenge(route.id, link, url, url.searchParams.get("standby") === "1");
  }

  private retireLegacyConnections(link: RelayLink | undefined) {
    for (const [socket, connection] of this.connections()) {
      if (!retiredConnection(connection)) continue;
      // A prior authenticated serving registration is the only positive evidence of incompatibility.
      if (
        link &&
        connection.role === "companion" &&
        connection.linkGeneration === link.generation &&
        !this.hostDaemon()
      ) {
        this.ctx.storage.kv.put(INCOMPATIBLE_LINK_KEY, link.generation);
      }
      socket.close(1008, "Relay transport retired");
    }
  }

  private async challenge(environmentId: string, link: RelayLink, url: URL, standby: boolean) {
    const publicKey = url.searchParams.get("key");
    if (!isEnvironmentKey(publicKey) || publicKey !== link.publicKey)
      return new Response(null, { status: 409 });
    const connections = this.connections();
    if (connections.filter(([, state]) => state.role === "pending").length >= MAX_RELAY_CHANNELS)
      return new Response(null, { status: 429 });
    if (
      standby &&
      connections.some(
        ([, state]) =>
          state.role === "standby" ||
          state.role === "draining" ||
          (state.role === "pending" && state.standby),
      )
    )
      return new Response(null, { status: 409 });
    const nonce = randomNonce();
    const challengedAt = Date.now();
    const { server, response } = this.upgrade({
      role: "pending",
      linkGeneration: link.generation,
      environmentId,
      publicKey,
      nonce,
      challengedAt,
      previousGeneration: this.hostDaemon()?.[1].generation ?? null,
      ...(standby && { standby: true }),
      version: 2,
    });
    server.send((standby ? RELAY_STANDBY_CHALLENGE : RELAY_CHALLENGE) + nonce);
    await this.scheduleAlarm(challengedAt + PROOF_TIMEOUT_MS);
    return response;
  }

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
      clearTimeout(pending.timer);
      this.pendingPreviews.delete(parsed.data.requestId);
      pending.resolve(parsed.data);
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
      socket.serializeAttachment({ ...connection, latencyMs: latency });
      return;
    }
  }

  private async withHostDaemonMailbox(
    socket: WebSocket,
    connection: Extract<Connection, { role: "companion" }>,
    operation: (
      environmentId: string,
      link: { accountId: string; generation: string },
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
    connection: Extract<Connection, { role: "standby" }>,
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
      previous[0].serializeAttachment({ ...previous[1], role: "draining" });
      this.v2.retire(previous[1].generation, "relay_overloaded");
    }
    socket.serializeAttachment({
      role: "companion",
      environmentId,
      generation: crypto.randomUUID(),
      linkGeneration: link.generation,
      latencyMs: connection.latencyMs,
      ...(previous && { previousGeneration: previous[1].generation }),
      version: 2,
    } satisfies Connection);
    this.ctx.storage.kv.put(LAST_SEEN_KEY, Date.now());
    this.ctx.storage.kv.delete(INCOMPATIBLE_LINK_KEY);
    // The published worker requests a mailbox drain when its local Runtime has taken ownership.
    await this.v2.refillPool();
  }

  private closeHostDaemon(
    socket: WebSocket,
    connection: Extract<Connection, { role: "companion" | "draining" }>,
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
      await this.v2.release(connection);
      return;
    }
    if (connection.role === "pending" || connection.role === "standby") return;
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
          previous[0].serializeAttachment({ ...previous[1], role: "companion" });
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
