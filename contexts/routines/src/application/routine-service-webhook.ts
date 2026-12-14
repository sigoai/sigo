import { openWebhookPayload, type SealedWebhookDelivery } from "@sigo/cloud-environments/contract";

import { WEBHOOK_DELIVERY_MAX_AGE_MS, type IngestSealedWebhookResponse } from "../contract.ts";
import {
  extractWebhookDedupKey,
  formatUntrustedWebhookPayload,
  verifyWebhookHmac,
} from "../domain/webhook.ts";
import { importX25519PrivateKey } from "./routine-service-helpers.ts";
import { type RoutineServiceRuntime } from "./routine-service-runtime.ts";

export interface WebhookOperationsApi {
  ingestSealedWebhook(
    delivery: SealedWebhookDelivery,
    ingestOptions?: { readonly now?: number | undefined; readonly offline?: boolean | undefined },
  ): Promise<IngestSealedWebhookResponse>;
  syncUnregisteredWebhookRoutes(): Promise<number>;
  getWebhookEndpointPublicMeta(routineId: string):
    | {
        readonly routeId: string;
        readonly ingressPublicKey: string;
        readonly tokenHash: string;
        readonly relayRegistered: boolean;
      }
    | undefined;
}

export function createWebhookOperations(runtime: RoutineServiceRuntime): WebhookOperationsApi {
  const { options, store, execution, clock } = runtime;
  async function ingestSealedWebhook(
    delivery: SealedWebhookDelivery,
    ingestOptions?: { readonly now?: number | undefined; readonly offline?: boolean | undefined },
  ): Promise<IngestSealedWebhookResponse> {
    const now = ingestOptions?.now ?? clock();
    const endpoint = store.getWebhookEndpointByRouteId(delivery.routeId);
    if (!endpoint) {
      return { outcome: "ignored", ack: true };
    }
    const routine = store.getRoutine(endpoint.routineId);
    if (!routine || !routine.enabled) {
      return { outcome: "ignored", ack: true, routineId: endpoint.routineId };
    }

    // 1. Expire deliveries queued older than 5 minutes before triggering work.
    if (now - delivery.receivedAt > WEBHOOK_DELIVERY_MAX_AGE_MS) {
      store.recordDelivery({
        deliveryId: delivery.deliveryId,
        routineId: routine.id,
        routeId: delivery.routeId,
        botId: routine.botId,
        dedupKey: `expired:${delivery.deliveryId}`,
        status: "expired",
        receivedAt: delivery.receivedAt,
        processedAt: now,
        now,
      });
      return { outcome: "expired", ack: true, routineId: routine.id };
    }

    // 2. Decrypt X25519 sealed box inside Host daemon.
    let privateKey: CryptoKey;
    try {
      privateKey = await importX25519PrivateKey(endpoint.ingressPrivateKeyPkcs8Base64);
    } catch {
      return { outcome: "ignored", ack: false, routineId: routine.id };
    }

    let plaintext;
    try {
      plaintext = await openWebhookPayload({
        privateKey,
        ingressPublicKey: endpoint.ingressPublicKey,
        routeId: endpoint.routeId,
        box: delivery.box,
      });
    } catch {
      return { outcome: "rejected_hmac", ack: true, routineId: routine.id };
    }

    const rawBodyBytes = Buffer.from(plaintext.bodyBase64, "base64");
    const rawBodyText = rawBodyBytes.toString("utf8");

    // 3. Verify optional HMAC signature inside Host daemon (fail closed).
    if (endpoint.hmacSecret) {
      const hmacCheck = verifyWebhookHmac({
        rawBody: rawBodyBytes,
        headers: plaintext.headers,
        secret: endpoint.hmacSecret,
        headerName: endpoint.hmacHeader,
        algorithm: endpoint.hmacAlgorithm,
      });
      if (!hmacCheck.ok) {
        store.recordDelivery({
          deliveryId: delivery.deliveryId,
          routineId: routine.id,
          routeId: delivery.routeId,
          botId: routine.botId,
          dedupKey: `rejected:${delivery.deliveryId}`,
          status: "rejected_hmac",
          receivedAt: delivery.receivedAt,
          processedAt: now,
          now,
        });
        return { outcome: "rejected_hmac", ack: true, routineId: routine.id };
      }
    }

    // 4. Deduplicate retries (by provider delivery header or deliveryId).
    const dedupKey = extractWebhookDedupKey(delivery.deliveryId, plaintext.headers, rawBodyBytes);
    const existingDelivery = store.findDeliveryByDedupKey(routine.id, dedupKey);
    if (existingDelivery) {
      return { outcome: "duplicate", ack: true, routineId: routine.id };
    }

    // 5. Wrap free-form webhook payload as untrusted content (marks turn tainted!).
    const entityKey = `routine:${routine.id}`;
    const offline = ingestOptions?.offline ?? options.isEnvironmentOffline?.() ?? false;
    const quotaStatus = options.quota?.checkSlotQuota(routine.botId, routine.modelSlot);
    const quotaExhausted = quotaStatus?.exhausted === true;
    const context = await execution.loadRoutineContext(routine.botId);

    // 6. Anti-storm coalescing when busy, offline, paused, or paused on quota.
    if (offline || quotaExhausted || context.botBusy || !context.botActive) {
      const compactSummary = JSON.stringify({
        method: plaintext.method,
        path: "/wh/redacted",
        headers: plaintext.headers,
        body: rawBodyText.slice(0, 4000),
      });
      const queued = store.coalesceQueuedDelivery({
        deliveryId: delivery.deliveryId,
        routineId: routine.id,
        routeId: delivery.routeId,
        botId: routine.botId,
        dedupKey,
        entityKey,
        receivedAt: delivery.receivedAt,
        payloadSummary: compactSummary,
        now,
      });

      if (quotaExhausted && quotaStatus?.subscriptionKey && options.quota) {
        const wrappedForQuota = formatUntrustedWebhookPayload({
          routineName: routine.name,
          method: plaintext.method,
          path: "/wh/redacted",
          headers: plaintext.headers,
          bodyText: rawBodyText,
          coalescedCount: queued.coalescedCount,
        });
        options.quota.enqueueQuotaEvent({
          subscriptionKey: quotaStatus.subscriptionKey,
          botId: routine.botId,
          routineId: routine.id,
          source: "webhook",
          entityKey,
          payload: {
            routineId: routine.id,
            routineName: routine.name,
            coalescedCount: queued.coalescedCount,
            untrustedPayload: wrappedForQuota.wrappedText.slice(0, 3000),
          },
        });
      }

      return {
        outcome: "coalesced",
        ack: true,
        routineId: routine.id,
        coalescedCount: queued.coalescedCount,
      };
    }

    // 7. Immediate untrusted execution: persist as `queued` first so a mid-turn crash recovers cleanly without losing the delivery.
    const compactSummary = JSON.stringify({
      method: plaintext.method,
      path: "/wh/redacted",
      headers: plaintext.headers,
      body: rawBodyText.slice(0, 4000),
    });
    store.recordDelivery({
      deliveryId: delivery.deliveryId,
      routineId: routine.id,
      routeId: delivery.routeId,
      botId: routine.botId,
      dedupKey,
      status: "queued",
      receivedAt: delivery.receivedAt,
      processedAt: null,
      payloadSummary: compactSummary,
      entityKey,
      now,
    });

    const wrapped = formatUntrustedWebhookPayload({
      routineName: routine.name,
      method: plaintext.method,
      path: "/wh/redacted",
      headers: plaintext.headers,
      bodyText: rawBodyText,
    });

    const runResult = await runtime.exec.executeRoutineHit({
      routine,
      triggerSummary: `Inbound webhook (${plaintext.method})`,
      triggerInput: wrapped.wrappedText,
      operationId: `rtn_wh_${delivery.deliveryId}`,
      tainted: true,
      now,
    });

    if (runResult.executed || runResult.queued) {
      store.markDeliveryStatus(delivery.deliveryId, "processed", now);
    }

    return {
      outcome: runResult.queued ? "coalesced" : "processed",
      ack: true,
      routineId: routine.id,
      ...(runResult.turnId !== undefined && { turnId: runResult.turnId }),
    };
  }

  async function syncUnregisteredWebhookRoutes(): Promise<number> {
    if (!options.relayRegistry) return 0;
    const now = clock();
    let synced = 0;
    for (const routine of store.listRoutines()) {
      if (routine.trigger.kind !== "webhook") continue;
      const endpoint = store.getWebhookEndpointByRoutineId(routine.id);
      if (!endpoint || endpoint.relayRegistered) continue;
      const ok = await options.relayRegistry
        .registerRoute({
          routeId: endpoint.routeId,
          botId: endpoint.botId,
          environmentId: endpoint.environmentId,
          ingressPublicKey: endpoint.ingressPublicKey,
          tokenHash: endpoint.tokenHash,
        })
        .catch(() => false);
      if (ok) {
        store.setWebhookRelayRegistered(endpoint.routeId, true, now);
        synced += 1;
      }
    }
    return synced;
  }

  function getWebhookEndpointPublicMeta(routineId: string) {
    const endpoint = store.getWebhookEndpointByRoutineId(routineId);
    if (!endpoint) return undefined;
    return {
      routeId: endpoint.routeId,
      ingressPublicKey: endpoint.ingressPublicKey,
      tokenHash: endpoint.tokenHash,
      relayRegistered: endpoint.relayRegistered,
    };
  }

  // ---- Bot-proposed routine mutations (require explicit SettingsCard confirmation) ----

  return {
    ingestSealedWebhook,
    syncUnregisteredWebhookRoutes,
    getWebhookEndpointPublicMeta,
  };
}
