import type { SealedWebhookDelivery } from "@sigo/cloud-environments/contract";
import type { RelayLink } from "@sigo/relay/contract";
import { WorkerEntrypoint } from "cloudflare:workers";

import type { EnvironmentRelay } from "./environment-relay.ts";

/**
 * Live Relay state the API may read or change (ADR-0040): online status, link disconnects on unlink and
 * Account deletion, and the sealed webhook mailbox. Mirrors `RelayControlPort` in `apps/server`; the self-host
 * Worker checks the two stay in sync at compile time.
 */
export function createRelayControl(relays: DurableObjectNamespace<EnvironmentRelay>) {
  return {
    environmentStatuses: (ids: string[]) =>
      Promise.all(ids.map((id) => relays.getByName(id).status())),
    publishLink: (environmentId: string, link: RelayLink) =>
      relays.getByName(environmentId).publishLink(link),
    fenceLink: (environmentId: string, generation: string, onlyOffline?: boolean) =>
      relays.getByName(environmentId).fenceLink(generation, onlyOffline),
    disconnectLink: (environmentId: string, generation: string, superseded?: RelayLink) =>
      relays.getByName(environmentId).disconnectLink(environmentId, generation, superseded),
    isSuperseded: (environmentId: string, accountId: string) =>
      relays.getByName(environmentId).isSuperseded(accountId),
    enqueueWebhook: (
      environmentId: string,
      accountId: string,
      generation: string,
      delivery: SealedWebhookDelivery,
    ) =>
      relays
        .getByName(environmentId)
        .enqueueWebhook(environmentId, accountId, generation, delivery),
    listPendingWebhooks: (environmentId: string, accountId: string, generation: string) =>
      relays.getByName(environmentId).listPendingWebhooks(environmentId, accountId, generation),
    ackWebhook: (
      environmentId: string,
      accountId: string,
      generation: string,
      deliveryId: string,
    ) =>
      relays.getByName(environmentId).ackWebhook(environmentId, accountId, generation, deliveryId),
    queuedWebhookCount: (environmentId: string, accountId: string) =>
      relays.getByName(environmentId).queuedWebhookCount(environmentId, accountId),
  };
}

/** Private entrypoint bound by `sigo-server` as `RELAY_CONTROL`; it has no public route. */
export class RelayControl extends WorkerEntrypoint<{
  ENVIRONMENT_RELAY: DurableObjectNamespace<EnvironmentRelay>;
}> {
  #control() {
    return createRelayControl(this.env.ENVIRONMENT_RELAY);
  }

  environmentStatuses(ids: string[]) {
    return this.#control().environmentStatuses(ids);
  }

  publishLink(environmentId: string, link: RelayLink) {
    return this.#control().publishLink(environmentId, link);
  }

  fenceLink(environmentId: string, generation: string, onlyOffline?: boolean) {
    return this.#control().fenceLink(environmentId, generation, onlyOffline);
  }

  disconnectLink(environmentId: string, generation: string, superseded?: RelayLink) {
    return this.#control().disconnectLink(environmentId, generation, superseded);
  }

  isSuperseded(environmentId: string, accountId: string) {
    return this.#control().isSuperseded(environmentId, accountId);
  }

  enqueueWebhook(
    environmentId: string,
    accountId: string,
    generation: string,
    delivery: SealedWebhookDelivery,
  ) {
    return this.#control().enqueueWebhook(environmentId, accountId, generation, delivery);
  }

  listPendingWebhooks(environmentId: string, accountId: string, generation: string) {
    return this.#control().listPendingWebhooks(environmentId, accountId, generation);
  }

  ackWebhook(environmentId: string, accountId: string, generation: string, deliveryId: string) {
    return this.#control().ackWebhook(environmentId, accountId, generation, deliveryId);
  }

  queuedWebhookCount(environmentId: string, accountId: string) {
    return this.#control().queuedWebhookCount(environmentId, accountId);
  }
}
