import type { SealedWebhookDelivery } from "@sigo/cloud-environments/contract";
import type { EnvironmentStatus, RelayLink } from "@sigo/relay/contract";

/**
 * What the API needs from live Relay state (ADR-0040). The official deployment reaches it over the private
 * `RelayControl` entrypoint of `sigo-relay`; the self-host Worker passes an in-process object. Every value crossing
 * this port is structured-clone safe so it can travel over Workers RPC unchanged.
 */
export interface RelayControlPort {
  environmentStatuses(ids: string[]): Promise<EnvironmentStatus[]>;
  publishLink(environmentId: string, link: RelayLink): Promise<boolean>;
  /**
   * Block admission under the exact link generation before unlinking. With `onlyOffline`, false means that the computer
   * is online and nothing changed.
   */
  fenceLink(environmentId: string, generation: string, onlyOffline?: boolean): Promise<boolean>;
  /**
   * Close the sockets admitted under a link generation that is being unlinked. With `superseded`, its Host daemon is
   * told that another Environment took its place (ADR-0100).
   */
  disconnectLink(environmentId: string, generation: string, superseded?: RelayLink): Promise<void>;
  /** Whether the last link of this Environment belonged to the Account and was replaced by another Environment. */
  isSuperseded(environmentId: string, accountId: string): Promise<boolean>;
  enqueueWebhook(
    environmentId: string,
    accountId: string,
    generation: string,
    delivery: SealedWebhookDelivery,
  ): Promise<{ queuedCount: number; deliveredLive: boolean } | undefined>;
  listPendingWebhooks(
    environmentId: string,
    accountId: string,
    generation: string,
  ): Promise<{ queuedCount: number; deliveries: SealedWebhookDelivery[] } | undefined>;
  ackWebhook(
    environmentId: string,
    accountId: string,
    generation: string,
    deliveryId: string,
  ): Promise<{ acknowledged: boolean; queuedCount: number } | undefined>;
  queuedWebhookCount(environmentId: string, accountId: string): Promise<number>;
}
