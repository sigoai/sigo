import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import type { RoutineTrigger, RoutineSummary } from "../contract.ts";
import type { InsertWebhookEndpointInput } from "./routine-store-records.ts";
import {
  mapDeliveryRow,
  mapWebhookRow,
  type WebhookEndpointRecord,
  type InboundDeliveryRecord,
} from "./routine-store-records.ts";
import type { RoutineVault } from "./vault.ts";

export interface WebhookMethods {
  upsertWebhookEndpoint(input: InsertWebhookEndpointInput, executor?: SqliteExecutor): void;

  getWebhookEndpointByRouteId(
    routeId: string,
    executor?: SqliteExecutor,
  ): WebhookEndpointRecord | undefined;

  getWebhookEndpointByRoutineId(
    routineId: string,
    executor?: SqliteExecutor,
  ): WebhookEndpointRecord | undefined;

  setWebhookRelayRegistered(
    routeId: string,
    registered: boolean,
    now: number,
    executor?: SqliteExecutor,
  ): void;

  deleteWebhookEndpointByRoutineId(routineId: string, executor?: SqliteExecutor): void;

  findDeliveryByDedupKey(
    routineId: string,
    dedupKey: string,
    executor?: SqliteExecutor,
  ): InboundDeliveryRecord | undefined;

  recordDelivery(
    input: {
      readonly deliveryId: string;
      readonly routineId: string;
      readonly routeId: string;
      readonly botId: string;
      readonly dedupKey: string;
      readonly status: InboundDeliveryRecord["status"];
      readonly receivedAt: number;
      readonly processedAt?: number | null | undefined;
      readonly coalescedCount?: number | undefined;
      readonly payloadSummary?: string | null | undefined;
      readonly entityKey?: string | null | undefined;
      readonly now: number;
    },
    executor?: SqliteExecutor,
  ): InboundDeliveryRecord;

  coalesceQueuedDelivery(
    input: {
      readonly deliveryId: string;
      readonly routineId: string;
      readonly routeId: string;
      readonly botId: string;
      readonly dedupKey: string;
      readonly entityKey: string;
      readonly receivedAt: number;
      readonly payloadSummary: string;
      readonly now: number;
    },
    executor?: SqliteExecutor,
  ): InboundDeliveryRecord;

  listQueuedDeliveries(
    routineId: string | undefined,
    executor?: SqliteExecutor,
  ): InboundDeliveryRecord[];

  markDeliveryStatus(
    deliveryId: string,
    status: "processed" | "expired",
    processedAt: number,
    executor?: SqliteExecutor,
  ): void;
}
export function createWebhookMethods(
  options: {
    readonly sqlite: SqliteStore;
    readonly vault: RoutineVault;
  },
  getRoutine: (routineId: string, executor?: SqliteExecutor) => RoutineSummary | undefined,
): WebhookMethods {
  const { sqlite, vault } = options;
  function ex(executor?: SqliteExecutor): SqliteExecutor {
    return executor ?? sqlite;
  }

  function upsertWebhookEndpoint(
    input: InsertWebhookEndpointInput,
    executor?: SqliteExecutor,
  ): void {
    ex(executor).run(
      `INSERT INTO routine_webhook_endpoints (
        route_id, routine_id, bot_id, environment_id, token_hash, url_origin,
        ingress_public_key, ingress_private_key_enc, hmac_secret_enc, hmac_header,
        hmac_algorithm, relay_registered, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (routine_id) DO UPDATE SET
        route_id = excluded.route_id,
        token_hash = excluded.token_hash,
        url_origin = excluded.url_origin,
        ingress_public_key = excluded.ingress_public_key,
        ingress_private_key_enc = excluded.ingress_private_key_enc,
        hmac_secret_enc = excluded.hmac_secret_enc,
        hmac_header = excluded.hmac_header,
        hmac_algorithm = excluded.hmac_algorithm,
        relay_registered = excluded.relay_registered,
        updated_at = excluded.updated_at`,
      input.routeId,
      input.routineId,
      input.botId,
      input.environmentId,
      input.tokenHash,
      input.urlOrigin,
      input.ingressPublicKey,
      vault.encrypt(input.ingressPrivateKeyPkcs8Base64),
      input.hmacSecret !== undefined ? vault.encrypt(input.hmacSecret) : null,
      input.hmacHeader ?? null,
      input.hmacAlgorithm,
      input.relayRegistered ? 1 : 0,
      input.now,
      input.now,
    );
  }

  function getWebhookEndpointByRouteId(
    routeId: string,
    executor?: SqliteExecutor,
  ): WebhookEndpointRecord | undefined {
    const raw = ex(executor).get(
      "SELECT * FROM routine_webhook_endpoints WHERE route_id = ?",
      routeId,
    );
    return raw ? mapWebhookRow(vault, raw) : undefined;
  }

  function getWebhookEndpointByRoutineId(
    routineId: string,
    executor?: SqliteExecutor,
  ): WebhookEndpointRecord | undefined {
    const raw = ex(executor).get(
      "SELECT * FROM routine_webhook_endpoints WHERE routine_id = ?",
      routineId,
    );
    return raw ? mapWebhookRow(vault, raw) : undefined;
  }

  function setWebhookRelayRegistered(
    routeId: string,
    registered: boolean,
    now: number,
    executor?: SqliteExecutor,
  ): void {
    const db = ex(executor);
    db.run(
      "UPDATE routine_webhook_endpoints SET relay_registered = ?, updated_at = ? WHERE route_id = ?",
      registered ? 1 : 0,
      now,
      routeId,
    );
    const endpoint = getWebhookEndpointByRouteId(routeId, db);
    if (!endpoint) return;
    const routine = getRoutine(endpoint.routineId, db);
    if (!routine || routine.trigger.kind !== "webhook") return;
    const updatedTrigger: RoutineTrigger = {
      ...routine.trigger,
      relayRegistered: registered,
    };
    db.run(
      "UPDATE routine_routines SET trigger_json = ?, updated_at = ? WHERE id = ?",
      JSON.stringify(updatedTrigger),
      now,
      routine.id,
    );
  }

  function deleteWebhookEndpointByRoutineId(routineId: string, executor?: SqliteExecutor): void {
    ex(executor).run("DELETE FROM routine_webhook_endpoints WHERE routine_id = ?", routineId);
  }

  function findDeliveryByDedupKey(
    routineId: string,
    dedupKey: string,
    executor?: SqliteExecutor,
  ): InboundDeliveryRecord | undefined {
    const raw = ex(executor).get(
      `SELECT * FROM routine_inbound_deliveries
       WHERE routine_id = ? AND dedup_key = ?
         AND status IN ('queued', 'coalesced', 'processed')
       LIMIT 1`,
      routineId,
      dedupKey,
    );
    return raw ? mapDeliveryRow(raw) : undefined;
  }

  function recordDelivery(
    input: {
      readonly deliveryId: string;
      readonly routineId: string;
      readonly routeId: string;
      readonly botId: string;
      readonly dedupKey: string;
      readonly status: InboundDeliveryRecord["status"];
      readonly receivedAt: number;
      readonly processedAt?: number | null | undefined;
      readonly coalescedCount?: number | undefined;
      readonly payloadSummary?: string | null | undefined;
      readonly entityKey?: string | null | undefined;
      readonly now: number;
    },
    executor?: SqliteExecutor,
  ): InboundDeliveryRecord {
    const db = ex(executor);
    db.run(
      `INSERT INTO routine_inbound_deliveries (
        delivery_id, routine_id, route_id, bot_id, dedup_key, status,
        received_at, processed_at, coalesced_count, payload_summary, entity_key, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (delivery_id) DO UPDATE SET
        status = excluded.status,
        processed_at = excluded.processed_at,
        coalesced_count = excluded.coalesced_count,
        payload_summary = COALESCE(excluded.payload_summary, routine_inbound_deliveries.payload_summary)`,
      input.deliveryId,
      input.routineId,
      input.routeId,
      input.botId,
      input.dedupKey,
      input.status,
      input.receivedAt,
      input.processedAt ?? null,
      input.coalescedCount ?? 1,
      input.payloadSummary ?? null,
      input.entityKey ?? null,
      input.now,
    );
    const raw = db.get(
      "SELECT * FROM routine_inbound_deliveries WHERE delivery_id = ?",
      input.deliveryId,
    );
    return mapDeliveryRow(raw);
  }

  function coalesceQueuedDelivery(
    input: {
      readonly deliveryId: string;
      readonly routineId: string;
      readonly routeId: string;
      readonly botId: string;
      readonly dedupKey: string;
      readonly entityKey: string;
      readonly receivedAt: number;
      readonly payloadSummary: string;
      readonly now: number;
    },
    executor?: SqliteExecutor,
  ): InboundDeliveryRecord {
    const db = ex(executor);
    const existingRaw = db.get(
      `SELECT * FROM routine_inbound_deliveries
       WHERE routine_id = ? AND entity_key = ? AND status = 'queued'
       ORDER BY received_at DESC LIMIT 1`,
      input.routineId,
      input.entityKey,
    );
    if (existingRaw) {
      const existing = mapDeliveryRow(existingRaw);
      const nextCount = existing.coalescedCount + 1;
      db.run(
        `UPDATE routine_inbound_deliveries
         SET coalesced_count = ?, payload_summary = ?, received_at = ?
         WHERE delivery_id = ?`,
        nextCount,
        input.payloadSummary,
        input.receivedAt,
        existing.deliveryId,
      );
      // Record the merged delivery ID as `coalesced` so retries with its dedupKey are deduplicated.
      if (input.deliveryId !== existing.deliveryId) {
        db.run(
          `INSERT OR IGNORE INTO routine_inbound_deliveries (
            delivery_id, routine_id, route_id, bot_id, dedup_key, status,
            received_at, processed_at, coalesced_count, payload_summary, entity_key, created_at
          ) VALUES (?, ?, ?, ?, ?, 'coalesced', ?, ?, 1, NULL, ?, ?)`,
          input.deliveryId,
          input.routineId,
          input.routeId,
          input.botId,
          input.dedupKey,
          input.receivedAt,
          input.now,
          input.entityKey,
          input.now,
        );
      }
      const updated = db.get(
        "SELECT * FROM routine_inbound_deliveries WHERE delivery_id = ?",
        existing.deliveryId,
      );
      return mapDeliveryRow(updated);
    }

    return recordDelivery(
      {
        deliveryId: input.deliveryId,
        routineId: input.routineId,
        routeId: input.routeId,
        botId: input.botId,
        dedupKey: input.dedupKey,
        status: "queued",
        receivedAt: input.receivedAt,
        coalescedCount: 1,
        payloadSummary: input.payloadSummary,
        entityKey: input.entityKey,
        now: input.now,
      },
      db,
    );
  }

  function listQueuedDeliveries(
    routineId: string | undefined,
    executor?: SqliteExecutor,
  ): InboundDeliveryRecord[] {
    const db = ex(executor);
    const rows = routineId
      ? db.all(
          `SELECT * FROM routine_inbound_deliveries
           WHERE routine_id = ? AND status = 'queued'
           ORDER BY received_at ASC`,
          routineId,
        )
      : db.all(
          `SELECT * FROM routine_inbound_deliveries
           WHERE status = 'queued'
           ORDER BY received_at ASC`,
        );
    return rows.map((raw) => mapDeliveryRow(raw));
  }

  function markDeliveryStatus(
    deliveryId: string,
    status: "processed" | "expired",
    processedAt: number,
    executor?: SqliteExecutor,
  ): void {
    ex(executor).run(
      "UPDATE routine_inbound_deliveries SET status = ?, processed_at = ? WHERE delivery_id = ?",
      status,
      processedAt,
      deliveryId,
    );
  }

  return {
    upsertWebhookEndpoint,
    getWebhookEndpointByRouteId,
    getWebhookEndpointByRoutineId,
    setWebhookRelayRegistered,
    deleteWebhookEndpointByRoutineId,
    findDeliveryByDedupKey,
    recordDelivery,
    coalesceQueuedDelivery,
    listQueuedDeliveries,
    markDeliveryStatus,
  };
}
