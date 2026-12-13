import type {
  PreviewProxyRequest,
  PreviewProxyResponse,
  SealedWebhookDelivery,
} from "@sigo/cloud-environments/contract";
import { SealedWebhookMailbox } from "@sigo/cloud-environments/server";
import type { EnvironmentStatus } from "@sigo/relay/contract";
import { findEnvironmentLinkState } from "@sigo/relay/server";
import { openDurableObjectSqliteStore } from "@sigo/sqlite-store";
import { DurableObject } from "cloudflare:workers";

import { openDatabase } from "./database.ts";
import { admitEnvironmentRequest } from "./environment-relay-admission.ts";
import {
  adaptStorage,
  connectionOf,
  LAST_SEEN_KEY,
  upgradeConnection,
  type CompanionConnection,
  type Connection,
} from "./environment-relay-connection.ts";
import {
  acknowledgeWebhook,
  activeMailboxLink,
  deliverPendingToHostDaemon,
  enqueueWebhookDelivery,
  listPendingWebhooks,
  queuedWebhookCount,
} from "./environment-relay-mailbox.ts";
import { proxyPreviewRequest, type PendingPreview } from "./environment-relay-preview.ts";
import {
  handleRelayAlarm,
  handleRelaySocketMessage,
  releaseRelaySocket,
  type RelaySessionDeps,
} from "./environment-relay-sessions.ts";

export { ENVIRONMENT_LINK_HEADER } from "./environment-relay-connection.ts";

/**
 * One DO per Environment: holds the Host daemon connection, browser tunnels, online status,
 * and the zero-knowledge `SealedWebhookMailbox` (X25519 ciphertext only, never plaintext).
 * Authorization (whether the Environment is registered, key matches, and Account owns it) is checked by the Worker against D1;
 * proof that the Host daemon holds the registered key happens here via challenge-response.
 */
export class EnvironmentRelay extends DurableObject<{ DB: D1Database }> {
  private mailboxInstance: SealedWebhookMailbox | null = null;
  private readonly pendingPreviews = new Map<string, PendingPreview>();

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

  private hostDaemon(): [WebSocket, CompanionConnection] | undefined {
    for (const [socket, connection] of this.connections())
      if (connection.role === "companion") return [socket, connection];
  }

  private upgrade(connection: Connection, tags: string[] = []) {
    return upgradeConnection(this.ctx, connection, tags);
  }

  private sessionDeps(): RelaySessionDeps {
    return {
      ctx: this.ctx,
      db: this.env.DB,
      pendingPreviews: this.pendingPreviews,
      connections: () => this.connections(),
      hostDaemon: () => this.hostDaemon(),
      withAdmissionGate: <T>(operation: () => Promise<T>) => this.withAdmissionGate(operation),
      activeMailboxLink: (environmentId, accountId, generation) =>
        activeMailboxLink(this.env.DB, environmentId, accountId, generation),
      deliverPendingToHostDaemon: (socket, environmentId, accountId, generation) =>
        deliverPendingToHostDaemon(
          this.mailbox(),
          this.env.DB,
          socket,
          environmentId,
          accountId,
          generation,
        ),
      acknowledgeWebhook: (environmentId, accountId, generation, deliveryId) =>
        acknowledgeWebhook(
          this.mailbox(),
          this.env.DB,
          environmentId,
          accountId,
          generation,
          deliveryId,
        ),
    };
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
    return this.withAdmissionGate(() =>
      enqueueWebhookDelivery(
        this.mailbox(),
        this.env.DB,
        this.hostDaemon(),
        environmentId,
        accountId,
        generation,
        delivery,
      ),
    );
  }

  listPendingWebhooks(
    environmentId: string,
    accountId: string,
    generation: string,
  ): Promise<{ queuedCount: number; deliveries: SealedWebhookDelivery[] } | undefined> {
    return this.withAdmissionGate(() =>
      listPendingWebhooks(this.mailbox(), this.env.DB, environmentId, accountId, generation),
    );
  }

  ackWebhook(
    environmentId: string,
    accountId: string,
    generation: string,
    deliveryId: string,
  ): Promise<{ acknowledged: boolean; queuedCount: number } | undefined> {
    return this.withAdmissionGate(async () => {
      if (!(await activeMailboxLink(this.env.DB, environmentId, accountId, generation))) return;
      return acknowledgeWebhook(
        this.mailbox(),
        this.env.DB,
        environmentId,
        accountId,
        generation,
        deliveryId,
      );
    });
  }

  async queuedWebhookCount(environmentId: string, accountId: string): Promise<number> {
    return queuedWebhookCount(this.mailbox(), this.env.DB, environmentId, accountId);
  }

  async purgeRouteWebhooks(routeId: string): Promise<number> {
    return this.mailbox().purgeRoute(routeId);
  }

  /** Forward an authenticated Live Preview HTTP request over the active Host daemon control socket. */
  async proxyPreview(
    input: Omit<PreviewProxyRequest, "requestId">,
  ): Promise<PreviewProxyResponse | null> {
    return proxyPreviewRequest(this.pendingPreviews, this.hostDaemon(), input);
  }

  fetch(request: Request): Promise<Response> {
    return this.withAdmissionGate(() =>
      admitEnvironmentRequest(request, {
        db: this.env.DB,
        storage: this.ctx.storage,
        connections: () => this.connections(),
        hostDaemon: () => this.hostDaemon(),
        upgrade: (connection, tags) => this.upgrade(connection, tags),
        ctxGetWebSockets: (tag) => this.ctx.getWebSockets(tag),
      }),
    );
  }

  async webSocketMessage(socket: WebSocket, message: ArrayBuffer | string) {
    await handleRelaySocketMessage(this.sessionDeps(), socket, message);
  }

  async alarm() {
    await handleRelayAlarm(this.ctx, () => this.connections());
  }

  async webSocketClose(socket: WebSocket) {
    await releaseRelaySocket(this.sessionDeps(), socket);
    if (socket.readyState !== WebSocket.CLOSED) socket.close(1000, "Relay connection closed");
  }

  async webSocketError(socket: WebSocket) {
    if (socket.readyState !== WebSocket.CLOSED) socket.close(1011, "Relay connection failed");
    await releaseRelaySocket(this.sessionDeps(), socket);
  }
}
