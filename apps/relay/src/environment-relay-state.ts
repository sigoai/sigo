import type { PreviewProxyResponse } from "@sigo/cloud-environments/contract";
import { RELAY_WEBHOOK_DELIVER } from "@sigo/cloud-environments/contract";
import { webhookRoutes } from "@sigo/cloud-environments/schema";
import { SealedWebhookMailbox } from "@sigo/cloud-environments/server";
import { RELAY_PROTOCOL_V2 } from "@sigo/relay/contract";
import { findEnvironmentLinkState } from "@sigo/relay/server";
import type { DurableObjectSqliteStorage } from "@sigo/sqlite-store";
import { openDurableObjectSqliteStore } from "@sigo/sqlite-store";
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
export const RELAY_ACCOUNT_HEADER = "X-Sigo-Relay-Account";

/** Connections that do not answer the challenge within this deadline are closed. */
export const PROOF_TIMEOUT_MS = 10_000;
export const STANDBY_TIMEOUT_MS = 30_000;
export const LAST_SEEN_KEY = "lastSeenAt";
export const INCOMPATIBLE_LINK_KEY = "incompatibleLinkGeneration";
export const V2_HOST_TAG = "relay-v2-host";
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
  hostDaemonConnection.extend({
    role: z.literal("draining"),
  }),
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
export type Connection = z.infer<typeof connectionSchema>;
export function connectionOf(socket: WebSocket): Connection {
  return connectionSchema.parse(socket.deserializeAttachment());
}
export function retiredConnection(connection: Connection): boolean {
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
/** A control socket of a Host daemon, authenticated or not yet. */
export function isHostControl({ role }: Connection): boolean {
  return role === "pending" || role === "standby" || role === "companion" || role === "draining";
}
export function randomNonce() {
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
export class EnvironmentRelayState extends DurableObject<{
  DB: D1Database;
}> {
  protected readonly links: LinkFence;
  protected readonly v2: RelayV2Sockets;
  protected mailboxQueue = Promise.resolve();
  protected mailboxInstance: SealedWebhookMailbox | null = null;
  protected readonly pendingPreviews = new Map<
    string,
    {
      readonly resolve: (value: PreviewProxyResponse | null) => void;
      readonly timer: ReturnType<typeof setTimeout>;
      readonly socket: WebSocket;
    }
  >();
  constructor(
    ctx: DurableObjectState,
    env: {
      DB: D1Database;
    },
  ) {
    super(ctx, env);
    this.links = new LinkFence(ctx.storage, env.DB);
    this.v2 = new RelayV2Sockets(
      ctx,
      () => {
        const host = this.hostDaemon();
        if (!host || !host[1].linkGeneration) return;
        const { linkGeneration } = host[1];
        if (this.links.isFenced(linkGeneration)) return;
        return [
          host[0],
          {
            ...host[1],
            linkGeneration,
            version: 2,
          },
        ];
      },
      (deadline) => this.scheduleAlarm(deadline),
    );
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }
  protected mailbox(): SealedWebhookMailbox {
    if (!this.mailboxInstance) {
      this.mailboxInstance = new SealedWebhookMailbox(
        openDurableObjectSqliteStore(adaptStorage(this.ctx.storage)),
      );
    }
    return this.mailboxInstance;
  }
  protected withMailboxQueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mailboxQueue.then(operation);
    this.mailboxQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  protected connections(): [WebSocket, Connection][] {
    return this.ctx
      .getWebSockets()
      .filter((socket) => socket.readyState === WebSocket.OPEN)
      .map((socket) => [socket, connectionOf(socket)]);
  }
  protected async scheduleAlarm(deadline: number): Promise<void> {
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || deadline < alarm) await this.ctx.storage.setAlarm(deadline);
  }
  protected hostDaemon():
    | [
        WebSocket,
        Extract<
          Connection,
          {
            role: "companion";
          }
        >,
      ]
    | undefined {
    for (const [socket, connection] of this.connections())
      if (connection.role === "companion" && connection.version === 2) return [socket, connection];
  }
  protected upgrade(connection: Connection) {
    const [client, server] = Object.values(new WebSocketPair());
    if (!client || !server) throw new Error("WebSocket pair unavailable.");
    this.ctx.acceptWebSocket(server, [V2_HOST_TAG]);
    server.serializeAttachment(connection);
    return {
      server,
      response: new Response(null, {
        status: 101,
        webSocket: client,
        headers: {
          "Sec-WebSocket-Protocol": RELAY_PROTOCOL_V2,
        },
      }),
    };
  }
  protected async mailboxScope(environmentId: string, accountId: string) {
    const entries = this.mailbox().entries();
    const legacyRoutes = entries.some((entry) => entry.accountId === null)
      ? await openDatabase(this.env.DB)
          .select({
            routeId: webhookRoutes.routeId,
            createdAt: webhookRoutes.createdAt,
          })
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
    return {
      entries,
      eligible,
    };
  }
  protected async activeMailboxLink(
    environmentId: string,
    accountId?: string,
    generation?: string,
  ) {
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
  protected async deliverPendingToHostDaemon(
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
}
