import type { PreviewProxyRequest, SealedWebhookDelivery } from "@sigo/cloud-environments/contract";
import {
  RELAY_PREVIEW_REQUEST,
  RELAY_WEBHOOK_DELIVER,
  type PreviewProxyResponse,
} from "@sigo/cloud-environments/contract";
import type { EnvironmentStatus, RelayLink } from "@sigo/relay/contract";
import {
  environmentLinkGenerationSchema,
  isEnvironmentKey,
  MAX_RELAY_CHANNELS,
  RELAY_CHALLENGE,
  RELAY_STANDBY_CHALLENGE,
  RELAY_V2_CLOSE,
} from "@sigo/relay/contract";

import { RELAY_ACCOUNT_HEADER } from "./environment-relay-state.ts";
import {
  PROOF_TIMEOUT_MS,
  LAST_SEEN_KEY,
  INCOMPATIBLE_LINK_KEY,
  retiredConnection,
  randomNonce,
} from "./environment-relay-state.ts";
import { EnvironmentRelayState, isHostControl } from "./environment-relay-state.ts";
import { matchRoute } from "./routes.ts";
export class EnvironmentRelayControl extends EnvironmentRelayState {
  async status(): Promise<EnvironmentStatus> {
    const hostDaemon = this.hostDaemon();
    const lastSeenAt = (await this.ctx.storage.get<number>(LAST_SEEN_KEY)) ?? null;
    return hostDaemon
      ? {
          online: true,
          latencyMs: hostDaemon[1].latencyMs,
          lastSeenAt: Date.now(),
        }
      : {
          online: false,
          latencyMs: null,
          lastSeenAt,
        };
  }
  async publishLink(link: RelayLink): Promise<boolean> {
    const applied = this.links.publish(link);
    await this.ctx.storage.sync();
    return applied;
  }

  /**
   * Close admission before the API marks the link unlinking in D1. With `onlyOffline`, a connected Host daemon keeps the
   * link open and the answer is false; nothing can connect between this check and the fence.
   */
  async fenceLink(generation: string, onlyOffline = false): Promise<boolean> {
    if (onlyOffline && this.hostDaemon()) return false;
    this.fenceGeneration(generation, true);
    this.v2.unlink(generation);
    await this.ctx.storage.sync();
    return true;
  }
  protected fenceGeneration(generation: string, admissionClosed = false) {
    if (!environmentLinkGenerationSchema.safeParse(generation).success)
      throw new Error("Invalid Relay link generation.");
    this.links.fence(generation, admissionClosed);
  }
  async disconnectLink(
    _environmentId: string,
    generation: string,
    superseded?: RelayLink,
  ): Promise<void> {
    this.fenceGeneration(generation);
    if (superseded) this.links.supersede(superseded);
    this.v2.unlink(generation);
    if (this.ctx.storage.kv.get<string>(INCOMPATIBLE_LINK_KEY) === generation)
      this.ctx.storage.kv.delete(INCOMPATIBLE_LINK_KEY);
    for (const [socket, connection] of this.connections()) {
      if (connection.role === "v2-closed" || connection.linkGeneration !== generation) continue;
      if (superseded && isHostControl(connection))
        socket.close(RELAY_V2_CLOSE.superseded, "superseded");
      else socket.close(1008, "Computer unlinked");
    }
    await this.ctx.storage.sync();
  }

  async isSuperseded(accountId: string): Promise<boolean> {
    return this.links.superseded()?.accountId === accountId;
  }

  /** Queues an X25519-sealed webhook delivery and immediately pushes it if Host daemon is online. */
  async enqueueWebhook(
    environmentId: string,
    accountId: string,
    generation: string,
    delivery: SealedWebhookDelivery,
  ): Promise<
    | {
        queuedCount: number;
        deliveredLive: boolean;
      }
    | undefined
  > {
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
      return {
        queuedCount,
        deliveredLive,
      };
    });
  }
  async listPendingWebhooks(
    environmentId: string,
    accountId: string,
    generation: string,
  ): Promise<
    | {
        queuedCount: number;
        deliveries: SealedWebhookDelivery[];
      }
    | undefined
  > {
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
  ): Promise<
    | {
        acknowledged: boolean;
        queuedCount: number;
      }
    | undefined
  > {
    return this.withMailboxQueue(async () => {
      if (!(await this.activeMailboxLink(environmentId, accountId, generation))) return;
      return this.acknowledgeWebhook(environmentId, accountId, generation, deliveryId);
    });
  }
  protected async acknowledgeWebhook(
    environmentId: string,
    accountId: string,
    generation: string,
    deliveryId: string,
  ) {
    const { eligible } = await this.mailboxScope(environmentId, accountId);
    if (!(await this.activeMailboxLink(environmentId, accountId, generation))) return;
    const allowed = eligible.some((entry) => entry.deliveryId === deliveryId);
    const acknowledged = allowed && this.mailbox().acknowledge(deliveryId).acknowledged;
    return {
      acknowledged,
      queuedCount: eligible.length - Number(acknowledged),
    };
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
      ...(input.cookie !== undefined && {
        cookie: input.cookie,
      }),
      ...(input.accept !== undefined && {
        accept: input.accept,
      }),
    };
    return new Promise<PreviewProxyResponse | null>((resolve) => {
      const finish = (response: PreviewProxyResponse | null) => {
        if (!this.pendingPreviews.delete(requestId)) return;
        clearTimeout(timer);
        resolve(response);
      };
      const timer = setTimeout(() => finish(null), 15_000);
      this.pendingPreviews.set(requestId, { finish, socket: hostDaemon[0] });
      try {
        hostDaemon[0].send(RELAY_PREVIEW_REQUEST + JSON.stringify(payload));
      } catch {
        finish(null);
      }
    });
  }
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const route = matchRoute(url);
    if (!route)
      return new Response(null, {
        status: 404,
      });
    await this.links.initialize(route.id);
    const link = this.links.current();
    this.retireLegacyConnections(link);
    if (route.role === "client") {
      if (!link || request.headers.get(RELAY_ACCOUNT_HEADER) !== link.accountId)
        return new Response(null, {
          status: 403,
        });
      const incompatible =
        this.ctx.storage.kv.get<string>(INCOMPATIBLE_LINK_KEY) === link.generation;
      return this.v2.admitClient(
        link.generation,
        incompatible ? "environment_update_required" : "environment_offline",
        request.signal,
      );
    }
    if (!link) {
      const superseded = this.links.superseded();
      if (
        route.role === "host" &&
        superseded &&
        url.searchParams.get("key") === superseded.publicKey
      )
        return this.v2.reject("superseded");
      return new Response(null, {
        status: 404,
      });
    }
    if (route.role === "data")
      return this.v2.claim(url.searchParams.get("ticket"), link.generation);
    return this.challenge(route.id, link, url, url.searchParams.get("standby") === "1");
  }
  protected retireLegacyConnections(link: RelayLink | undefined) {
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
  protected async challenge(environmentId: string, link: RelayLink, url: URL, standby: boolean) {
    const publicKey = url.searchParams.get("key");
    if (!isEnvironmentKey(publicKey) || publicKey !== link.publicKey)
      return new Response(null, {
        status: 409,
      });
    const connections = this.connections();
    if (connections.filter(([, state]) => state.role === "pending").length >= MAX_RELAY_CHANNELS)
      return new Response(null, {
        status: 429,
      });
    if (
      standby &&
      connections.some(
        ([, state]) =>
          state.role === "standby" ||
          state.role === "draining" ||
          (state.role === "pending" && state.standby),
      )
    )
      return new Response(null, {
        status: 409,
      });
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
      ...(standby && {
        standby: true,
      }),
      version: 2,
    });
    server.send((standby ? RELAY_STANDBY_CHALLENGE : RELAY_CHALLENGE) + nonce);
    await this.scheduleAlarm(challengedAt + PROOF_TIMEOUT_MS);
    return response;
  }
}
