import { createHash } from "node:crypto";

import {
  environmentWebhookAckPath,
  environmentWebhookMailboxPath,
  RELAY_WEBHOOK_ACK,
  RELAY_WEBHOOK_DELIVER,
  RELAY_WEBHOOK_DRAIN,
  sealedWebhookDeliverySchema,
  WEBHOOK_ROUTES_PATH,
  webhookMailboxResponseSchema,
} from "@sigo/cloud-environments/contract";
import { ENVIRONMENT_REQUEST_SCHEME, environmentRequestMessage } from "@sigo/relay/contract";
import type { RelayWebhookRegistryPort, RoutineService } from "@sigo/routines/server";

export interface RelayWebhookBridgeOptions {
  readonly service: () => RoutineService;
  readonly environmentId: string;
  readonly serviceOrigin: () => URL | undefined;
  readonly signEnvironmentMessage: (message: string) => Promise<string>;
  readonly now: () => number;
  readonly fetch: typeof globalThis.fetch;
  /** Count one intake pass as daemon activity so an on-demand Runtime does not idle out mid-flight. */
  readonly trackActivity: <T>(run: () => Promise<T>) => Promise<T>;
}

export interface RelayWebhookBridge {
  /** Register and delete Webhook routes on the Relay service. */
  readonly registry: RelayWebhookRegistryPort;
  /** Pull and process pending sealed webhook deliveries via signed HTTP fallback. */
  drainMailbox(): Promise<number>;
  /** Relay WebSocket became ready: sync routes and drain queued deliveries. */
  onRelayReady(sendFrame: (frame: string) => void): void;
  /** Handle incoming Relay control frames (`webhook:deliver `). Returns true when handled. */
  onControlFrame(frame: string, sendFrame: (frame: string) => void): boolean;
}

/**
 * Sealed Webhook intake for Routines over `apps/relay`: signed route registration, mailbox drain,
 * and `webhook:deliver` control frames with ack-on-success.
 */
export function createRelayWebhookBridge(options: RelayWebhookBridgeOptions): RelayWebhookBridge {
  async function buildSignedEnvAuthHeader(
    method: string,
    path: string,
    body: string,
  ): Promise<string> {
    const timestamp = options.now();
    const bodyDigest = createHash("sha256").update(body).digest("base64url");
    const msg = environmentRequestMessage({ method, path, timestamp, bodyDigest });
    const sig = await options.signEnvironmentMessage(msg);
    return `${ENVIRONMENT_REQUEST_SCHEME} ${timestamp}.${sig}`;
  }

  const registry: RelayWebhookRegistryPort = {
    async registerRoute(input): Promise<boolean> {
      const origin = options.serviceOrigin();
      if (!origin) return false;
      const body = JSON.stringify(input);
      const auth = await buildSignedEnvAuthHeader("POST", WEBHOOK_ROUTES_PATH, body);
      const res = await options.fetch(new URL(WEBHOOK_ROUTES_PATH, origin), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: auth,
        },
        body,
      });
      return res.ok;
    },
    async deleteRoute(): Promise<void> {
      // Relay route deletion requires an account session or environment cleanup; local endpoint removal stops intake immediately.
    },
  };

  async function drainMailbox(): Promise<number> {
    return options.trackActivity(async () => {
      const origin = options.serviceOrigin();
      if (!origin) return 0;
      const path = environmentWebhookMailboxPath(options.environmentId);
      const auth = await buildSignedEnvAuthHeader("GET", path, "");
      const res = await options.fetch(new URL(path, origin), {
        method: "GET",
        headers: { Authorization: auth },
      });
      if (!res.ok) return 0;
      const parsed = webhookMailboxResponseSchema.safeParse(await res.json());
      if (!parsed.success) return 0;

      let processed = 0;
      for (const delivery of parsed.data.deliveries) {
        const result = await options.service().ingestSealedWebhook(delivery);
        if (result.ack) {
          const ackPath = environmentWebhookAckPath(options.environmentId, delivery.deliveryId);
          const ackAuth = await buildSignedEnvAuthHeader("POST", ackPath, "");
          await options
            .fetch(new URL(ackPath, origin), {
              method: "POST",
              headers: { Authorization: ackAuth },
            })
            .catch(() => undefined);
        }
        processed += 1;
      }
      return processed;
    });
  }

  return {
    registry,
    drainMailbox,
    onRelayReady(sendFrame) {
      void options
        .trackActivity(() => options.service().syncUnregisteredWebhookRoutes())
        .catch(() => undefined);
      sendFrame(RELAY_WEBHOOK_DRAIN);
      void drainMailbox().catch(() => undefined);
    },
    onControlFrame(frame, sendFrame) {
      if (!frame.startsWith(RELAY_WEBHOOK_DELIVER)) return false;
      const rawJson = frame.slice(RELAY_WEBHOOK_DELIVER.length);
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawJson);
      } catch {
        return true;
      }
      const parsed = sealedWebhookDeliverySchema.safeParse(parsedJson);
      if (!parsed.success) return true;

      void options
        .trackActivity(() =>
          options
            .service()
            .ingestSealedWebhook(parsed.data)
            .then((res) => {
              if (res.ack) {
                sendFrame(`${RELAY_WEBHOOK_ACK}${parsed.data.deliveryId}`);
              }
            }),
        )
        .catch(() => {
          // Leave unacked so the next reconnect/drain retries delivery safely.
        });
      return true;
    },
  };
}
