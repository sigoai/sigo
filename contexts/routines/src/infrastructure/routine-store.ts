import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  conditionStateKindSchema,
  conditionStateSnapshotSchema,
  routineModelSlotSchema,
  routineOutputRecordSchema,
  routineTriggerKindSchema,
  routineTriggerSchema,
  type ConditionStateSnapshot,
  type RoutineModelSlot,
  type RoutineOutputRecord,
  type RoutineProposalAction,
  type RoutineSummary,
  type RoutineTrigger,
} from "../contract.ts";
import { createUninitializedConditionState } from "../domain/condition.ts";
import type { RoutineVault } from "./vault.ts";

const routineRowSchema = z.object({
  id: z.string(),
  environment_id: z.string(),
  bot_id: z.string(),
  name: z.string(),
  instructions: z.string(),
  trigger_kind: routineTriggerKindSchema,
  trigger_json: z.string(),
  model_slot: routineModelSlotSchema,
  enabled: z.number().int(),
  cooldown_ms: z.number().int(),
  last_notified_at: z.number().int().nullable(),
  last_fired_at: z.number().int().nullable(),
  next_run_at: z.number().int().nullable(),
  version: z.number().int(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
});

const conditionStateRowSchema = z.object({
  routine_id: z.string(),
  state: conditionStateKindSchema,
  baseline_value: z.number().nullable(),
  last_value: z.number().nullable(),
  last_fingerprint: z.string().nullable(),
  last_checked_at: z.number().int().nullable(),
  triggered_at: z.number().int().nullable(),
  rearmed_at: z.number().int().nullable(),
  consecutive_errors: z.number().int(),
  last_error: z.string().nullable(),
  updated_at: z.number().int(),
});

const webhookEndpointRowSchema = z.object({
  route_id: z.string(),
  routine_id: z.string(),
  bot_id: z.string(),
  environment_id: z.string(),
  token_hash: z.string(),
  url_origin: z.string(),
  ingress_public_key: z.string(),
  ingress_private_key_enc: z.string(),
  hmac_secret_enc: z.string().nullable(),
  hmac_header: z.string().nullable(),
  hmac_algorithm: z.literal("sha256"),
  relay_registered: z.number().int(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
});

const deliveryRowSchema = z.object({
  delivery_id: z.string(),
  routine_id: z.string(),
  route_id: z.string(),
  bot_id: z.string(),
  dedup_key: z.string(),
  status: z.enum(["queued", "coalesced", "processed", "expired", "rejected_hmac", "duplicate"]),
  received_at: z.number().int(),
  processed_at: z.number().int().nullable(),
  coalesced_count: z.number().int(),
  payload_summary: z.string().nullable(),
  entity_key: z.string().nullable(),
  created_at: z.number().int(),
});

const outputRowSchema = z.object({
  id: z.string(),
  routine_id: z.string(),
  bot_id: z.string(),
  turn_id: z.string().nullable(),
  trigger_kind: routineTriggerKindSchema,
  trigger_summary: z.string(),
  output_text: z.string(),
  model_slot: routineModelSlotSchema,
  tainted: z.number().int(),
  push_suppressed_reason: z.enum(["cooldown", "bot_muted", "paused"]).nullable(),
  created_at: z.number().int(),
});

const proposalRowSchema = z.object({
  id: z.string(),
  bot_id: z.string(),
  card_id: z.string().nullable(),
  action: z.enum(["create", "update", "toggle", "delete"]),
  target_routine_id: z.string().nullable(),
  expected_version: z.number().int().nullable(),
  proposal_json: z.string(),
  status: z.enum(["pending", "applied", "rejected", "stale"]),
  stale_reason: z.string().nullable(),
  created_at: z.number().int(),
  settled_at: z.number().int().nullable(),
});

export interface WebhookEndpointRecord {
  readonly routeId: string;
  readonly routineId: string;
  readonly botId: string;
  readonly environmentId: string;
  readonly tokenHash: string;
  readonly urlOrigin: string;
  readonly ingressPublicKey: string;
  readonly ingressPrivateKeyPkcs8Base64: string;
  readonly hmacSecret?: string | undefined;
  readonly hmacHeader?: string | undefined;
  readonly hmacAlgorithm: "sha256";
  readonly relayRegistered: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface InboundDeliveryRecord {
  readonly deliveryId: string;
  readonly routineId: string;
  readonly routeId: string;
  readonly botId: string;
  readonly dedupKey: string;
  readonly status: "queued" | "coalesced" | "processed" | "expired" | "rejected_hmac" | "duplicate";
  readonly receivedAt: number;
  readonly processedAt: number | null;
  readonly coalescedCount: number;
  readonly payloadSummary: string | null;
  readonly entityKey: string | null;
  readonly createdAt: number;
}

export interface RoutineProposalRecord {
  readonly id: string;
  readonly botId: string;
  readonly cardId: string | null;
  readonly action: RoutineProposalAction;
  readonly targetRoutineId: string | null;
  readonly expectedVersion: number | null;
  readonly proposalJson: string;
  readonly status: "pending" | "applied" | "rejected" | "stale";
  readonly staleReason: string | null;
  readonly createdAt: number;
  readonly settledAt: number | null;
}

export interface InsertRoutineRow {
  readonly id: string;
  readonly environmentId: string;
  readonly botId: string;
  readonly name: string;
  readonly instructions: string;
  readonly trigger: RoutineTrigger;
  readonly modelSlot: RoutineModelSlot;
  readonly enabled: boolean;
  readonly cooldownMs: number;
  readonly nextRunAt: number | null;
  readonly now: number;
}

export interface InsertWebhookEndpointInput {
  readonly routeId: string;
  readonly routineId: string;
  readonly botId: string;
  readonly environmentId: string;
  readonly tokenHash: string;
  readonly urlOrigin: string;
  readonly ingressPublicKey: string;
  readonly ingressPrivateKeyPkcs8Base64: string;
  readonly hmacSecret?: string | undefined;
  readonly hmacHeader?: string | undefined;
  readonly hmacAlgorithm: "sha256";
  readonly relayRegistered: boolean;
  readonly now: number;
}

export interface RoutineStore {
  readonly sqlite: SqliteStore;
  readonly environmentId: string;

  listRoutines(botId?: string, executor?: SqliteExecutor): RoutineSummary[];
  getRoutine(routineId: string, executor?: SqliteExecutor): RoutineSummary | undefined;
  insertRoutine(input: InsertRoutineRow, executor?: SqliteExecutor): RoutineSummary;
  updateRoutine(
    routineId: string,
    patch: {
      readonly expectedVersion?: number | undefined;
      readonly name?: string | undefined;
      readonly instructions?: string | undefined;
      readonly trigger?: RoutineTrigger | undefined;
      readonly modelSlot?: RoutineModelSlot | undefined;
      readonly enabled?: boolean | undefined;
      readonly cooldownMs?: number | undefined;
      readonly nextRunAt?: number | null | undefined;
      readonly now: number;
    },
    executor?: SqliteExecutor,
  ):
    | { readonly ok: true; readonly routine: RoutineSummary }
    | { readonly ok: false; readonly reason: "not_found" | "version_conflict" };
  deleteRoutine(
    routineId: string,
    expectedVersion?: number,
    executor?: SqliteExecutor,
  ):
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: "not_found" | "version_conflict" };
  deleteRoutinesForBot(botId: string, executor?: SqliteExecutor): string[];

  markRoutineFired(
    routineId: string,
    input: {
      readonly firedAt: number;
      readonly notifiedAt?: number | undefined;
      readonly nextRunAt?: number | null | undefined;
    },
    executor?: SqliteExecutor,
  ): void;
  setNextRunAt(
    routineId: string,
    nextRunAt: number | null,
    now: number,
    executor?: SqliteExecutor,
  ): void;
  getNextScheduledWakeAt(executor?: SqliteExecutor): number | null;
  listDueRoutines(
    kind: "schedule" | "condition",
    now: number,
    executor?: SqliteExecutor,
  ): RoutineSummary[];

  getConditionState(routineId: string, executor?: SqliteExecutor): ConditionStateSnapshot;
  saveConditionState(
    routineId: string,
    state: ConditionStateSnapshot,
    now: number,
    executor?: SqliteExecutor,
  ): void;
  resetAllConditionBaselines(now: number, executor?: SqliteExecutor): number;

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
  consumeQueuedDeliveries(
    routineId: string | undefined,
    now: number,
    executor?: SqliteExecutor,
  ): InboundDeliveryRecord[];

  recordOutput(input: RoutineOutputRecord, executor?: SqliteExecutor): RoutineOutputRecord;
  listRecentOutputs(
    routineId: string,
    limit?: number,
    executor?: SqliteExecutor,
  ): RoutineOutputRecord[];

  isBotMuted(botId: string, executor?: SqliteExecutor): boolean;
  setBotMuted(botId: string, muted: boolean, now: number, executor?: SqliteExecutor): boolean;

  insertProposal(
    input: {
      readonly id: string;
      readonly botId: string;
      readonly cardId: string | null;
      readonly action: RoutineProposalAction;
      readonly targetRoutineId: string | null;
      readonly expectedVersion: number | null;
      readonly proposalJson: string;
      readonly now: number;
    },
    executor?: SqliteExecutor,
  ): RoutineProposalRecord;
  attachProposalCardId(proposalId: string, cardId: string, executor?: SqliteExecutor): void;
  getProposalById(proposalId: string, executor?: SqliteExecutor): RoutineProposalRecord | undefined;
  getProposalByCardId(cardId: string, executor?: SqliteExecutor): RoutineProposalRecord | undefined;
  listPendingProposalsForRoutine(
    routineId: string,
    executor?: SqliteExecutor,
  ): RoutineProposalRecord[];
  settleProposal(
    proposalId: string,
    status: "applied" | "rejected" | "stale",
    now: number,
    staleReason?: string,
    executor?: SqliteExecutor,
  ): void;
}

function mapConditionRow(raw: unknown): ConditionStateSnapshot {
  const row = conditionStateRowSchema.parse(raw);
  return conditionStateSnapshotSchema.parse({
    state: row.state,
    baselineValue: row.baseline_value,
    lastValue: row.last_value,
    lastFingerprint: row.last_fingerprint,
    lastCheckedAt: row.last_checked_at,
    triggeredAt: row.triggered_at,
    rearmedAt: row.rearmed_at,
    consecutiveErrors: row.consecutive_errors,
    lastError: row.last_error,
  });
}

function mapDeliveryRow(raw: unknown): InboundDeliveryRecord {
  const row = deliveryRowSchema.parse(raw);
  return {
    deliveryId: row.delivery_id,
    routineId: row.routine_id,
    routeId: row.route_id,
    botId: row.bot_id,
    dedupKey: row.dedup_key,
    status: row.status,
    receivedAt: row.received_at,
    processedAt: row.processed_at,
    coalescedCount: row.coalesced_count,
    payloadSummary: row.payload_summary,
    entityKey: row.entity_key,
    createdAt: row.created_at,
  };
}

function mapOutputRow(raw: unknown): RoutineOutputRecord {
  const row = outputRowSchema.parse(raw);
  return routineOutputRecordSchema.parse({
    id: row.id,
    routineId: row.routine_id,
    botId: row.bot_id,
    turnId: row.turn_id,
    triggerKind: row.trigger_kind,
    triggerSummary: row.trigger_summary,
    outputText: row.output_text,
    modelSlot: row.model_slot,
    tainted: row.tainted !== 0,
    pushSuppressedReason: row.push_suppressed_reason,
    createdAt: row.created_at,
  });
}

function mapProposalRow(raw: unknown): RoutineProposalRecord {
  const row = proposalRowSchema.parse(raw);
  return {
    id: row.id,
    botId: row.bot_id,
    cardId: row.card_id,
    action: row.action,
    targetRoutineId: row.target_routine_id,
    expectedVersion: row.expected_version,
    proposalJson: row.proposal_json,
    status: row.status,
    staleReason: row.stale_reason,
    createdAt: row.created_at,
    settledAt: row.settled_at,
  };
}

/** Construct the authoritative SQLite repository for `@sigo/routines` over `bots.sqlite`. */
export function createRoutineStore(options: {
  readonly sqlite: SqliteStore;
  readonly vault: RoutineVault;
  readonly environmentId: string;
}): RoutineStore {
  const { sqlite, vault, environmentId } = options;

  function ex(executor?: SqliteExecutor): SqliteExecutor {
    return executor ?? sqlite;
  }

  function getConditionState(routineId: string, executor?: SqliteExecutor): ConditionStateSnapshot {
    const raw = ex(executor).get(
      "SELECT * FROM routine_condition_states WHERE routine_id = ?",
      routineId,
    );
    return raw ? mapConditionRow(raw) : createUninitializedConditionState();
  }

  function mapRoutineRow(raw: unknown, executor?: SqliteExecutor): RoutineSummary {
    const row = routineRowSchema.parse(raw);
    const trigger = routineTriggerSchema.parse(JSON.parse(row.trigger_json));
    const conditionState =
      trigger.kind === "condition" ? getConditionState(row.id, executor) : undefined;
    return {
      id: row.id,
      environmentId: row.environment_id,
      botId: row.bot_id,
      name: row.name,
      instructions: row.instructions,
      trigger,
      modelSlot: row.model_slot,
      enabled: row.enabled !== 0,
      cooldownMs: row.cooldown_ms,
      lastNotifiedAt: row.last_notified_at,
      lastFiredAt: row.last_fired_at,
      nextRunAt: row.next_run_at,
      version: row.version,
      ...(conditionState !== undefined && { conditionState }),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function mapWebhookRow(raw: unknown): WebhookEndpointRecord {
    const row = webhookEndpointRowSchema.parse(raw);
    const hmacSecret =
      row.hmac_secret_enc !== null ? vault.decrypt(row.hmac_secret_enc) : undefined;
    return {
      routeId: row.route_id,
      routineId: row.routine_id,
      botId: row.bot_id,
      environmentId: row.environment_id,
      tokenHash: row.token_hash,
      urlOrigin: row.url_origin,
      ingressPublicKey: row.ingress_public_key,
      ingressPrivateKeyPkcs8Base64: vault.decrypt(row.ingress_private_key_enc),
      ...(hmacSecret !== undefined && { hmacSecret }),
      ...(row.hmac_header !== null && { hmacHeader: row.hmac_header }),
      hmacAlgorithm: row.hmac_algorithm,
      relayRegistered: row.relay_registered !== 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function listRoutines(botId?: string, executor?: SqliteExecutor): RoutineSummary[] {
    const db = ex(executor);
    const rows = botId
      ? db.all("SELECT * FROM routine_routines WHERE bot_id = ? ORDER BY created_at ASC", botId)
      : db.all("SELECT * FROM routine_routines ORDER BY created_at ASC");
    return rows.map((row) => mapRoutineRow(row, db));
  }

  function getRoutine(routineId: string, executor?: SqliteExecutor): RoutineSummary | undefined {
    const db = ex(executor);
    const raw = db.get("SELECT * FROM routine_routines WHERE id = ?", routineId);
    return raw ? mapRoutineRow(raw, db) : undefined;
  }

  function saveConditionState(
    routineId: string,
    state: ConditionStateSnapshot,
    now: number,
    executor?: SqliteExecutor,
  ): void {
    ex(executor).run(
      `INSERT INTO routine_condition_states (
        routine_id, state, baseline_value, last_value, last_fingerprint,
        last_checked_at, triggered_at, rearmed_at, consecutive_errors, last_error, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (routine_id) DO UPDATE SET
        state = excluded.state,
        baseline_value = excluded.baseline_value,
        last_value = excluded.last_value,
        last_fingerprint = excluded.last_fingerprint,
        last_checked_at = excluded.last_checked_at,
        triggered_at = excluded.triggered_at,
        rearmed_at = excluded.rearmed_at,
        consecutive_errors = excluded.consecutive_errors,
        last_error = excluded.last_error,
        updated_at = excluded.updated_at`,
      routineId,
      state.state,
      state.baselineValue,
      state.lastValue,
      state.lastFingerprint,
      state.lastCheckedAt,
      state.triggeredAt,
      state.rearmedAt,
      state.consecutiveErrors,
      state.lastError,
      now,
    );
  }

  function insertRoutine(input: InsertRoutineRow, executor?: SqliteExecutor): RoutineSummary {
    const db = ex(executor);
    db.run(
      `INSERT INTO routine_routines (
        id, environment_id, bot_id, name, instructions,
        trigger_kind, trigger_json, model_slot, enabled, cooldown_ms,
        last_notified_at, last_fired_at, next_run_at, version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, 1, ?, ?)`,
      input.id,
      input.environmentId,
      input.botId,
      input.name,
      input.instructions,
      input.trigger.kind,
      JSON.stringify(input.trigger),
      input.modelSlot,
      input.enabled ? 1 : 0,
      input.cooldownMs,
      input.nextRunAt,
      input.now,
      input.now,
    );
    if (input.trigger.kind === "condition") {
      saveConditionState(input.id, createUninitializedConditionState(), input.now, db);
    }
    const inserted = getRoutine(input.id, db);
    if (!inserted) throw new Error(`Inserted routine "${input.id}" could not be reloaded.`);
    return inserted;
  }

  function updateRoutine(
    routineId: string,
    patch: {
      readonly expectedVersion?: number | undefined;
      readonly name?: string | undefined;
      readonly instructions?: string | undefined;
      readonly trigger?: RoutineTrigger | undefined;
      readonly modelSlot?: RoutineModelSlot | undefined;
      readonly enabled?: boolean | undefined;
      readonly cooldownMs?: number | undefined;
      readonly nextRunAt?: number | null | undefined;
      readonly now: number;
    },
    executor?: SqliteExecutor,
  ):
    | { readonly ok: true; readonly routine: RoutineSummary }
    | { readonly ok: false; readonly reason: "not_found" | "version_conflict" } {
    const db = ex(executor);
    const current = getRoutine(routineId, db);
    if (!current) return { ok: false, reason: "not_found" };
    if (patch.expectedVersion !== undefined && current.version !== patch.expectedVersion) {
      return { ok: false, reason: "version_conflict" };
    }

    const nextName = patch.name ?? current.name;
    const nextInstructions = patch.instructions ?? current.instructions;
    const nextTrigger = patch.trigger ?? current.trigger;
    const nextModelSlot = patch.modelSlot ?? current.modelSlot;
    const nextEnabled = patch.enabled ?? current.enabled;
    const nextCooldown = patch.cooldownMs ?? current.cooldownMs;
    const nextRunAt = patch.nextRunAt !== undefined ? patch.nextRunAt : current.nextRunAt;

    const res = db.run(
      `UPDATE routine_routines
       SET name = ?, instructions = ?, trigger_kind = ?, trigger_json = ?,
           model_slot = ?, enabled = ?, cooldown_ms = ?, next_run_at = ?,
           version = version + 1, updated_at = ?
       WHERE id = ? AND version = ?`,
      nextName,
      nextInstructions,
      nextTrigger.kind,
      JSON.stringify(nextTrigger),
      nextModelSlot,
      nextEnabled ? 1 : 0,
      nextCooldown,
      nextRunAt,
      patch.now,
      routineId,
      current.version,
    );
    if (res.changes === 0) return { ok: false, reason: "version_conflict" };

    if (nextTrigger.kind === "condition" && patch.trigger !== undefined) {
      // Reset condition baseline when condition configuration changes so it never fires spuriously.
      saveConditionState(routineId, createUninitializedConditionState(), patch.now, db);
    }

    const updated = getRoutine(routineId, db);
    if (!updated) return { ok: false, reason: "not_found" };
    return { ok: true, routine: updated };
  }

  function deleteRoutine(
    routineId: string,
    expectedVersion?: number,
    executor?: SqliteExecutor,
  ):
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: "not_found" | "version_conflict" } {
    const db = ex(executor);
    const current = getRoutine(routineId, db);
    if (!current) return { ok: false, reason: "not_found" };
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      return { ok: false, reason: "version_conflict" };
    }
    const res = db.run(
      "DELETE FROM routine_routines WHERE id = ? AND version = ?",
      routineId,
      current.version,
    );
    if (res.changes === 0) return { ok: false, reason: "version_conflict" };
    return { ok: true };
  }

  function deleteRoutinesForBot(botId: string, executor?: SqliteExecutor): string[] {
    const db = ex(executor);
    const routes = db
      .all("SELECT route_id FROM routine_webhook_endpoints WHERE bot_id = ?", botId)
      .map((row) => String(row["route_id"]));
    db.run("DELETE FROM routine_routines WHERE bot_id = ?", botId);
    db.run("DELETE FROM routine_bot_preferences WHERE bot_id = ?", botId);
    db.run("DELETE FROM routine_proposals WHERE bot_id = ?", botId);
    return routes;
  }

  function markRoutineFired(
    routineId: string,
    input: {
      readonly firedAt: number;
      readonly notifiedAt?: number | undefined;
      readonly nextRunAt?: number | null | undefined;
    },
    executor?: SqliteExecutor,
  ): void {
    const db = ex(executor);
    const updates = ["last_fired_at = ?", "updated_at = ?"];
    const params: Array<string | number | null> = [input.firedAt, input.firedAt];
    if (input.notifiedAt !== undefined) {
      updates.push("last_notified_at = ?");
      params.push(input.notifiedAt);
    }
    if (input.nextRunAt !== undefined) {
      updates.push("next_run_at = ?");
      params.push(input.nextRunAt);
    }
    params.push(routineId);
    db.run(`UPDATE routine_routines SET ${updates.join(", ")} WHERE id = ?`, ...params);
  }

  function setNextRunAt(
    routineId: string,
    nextRunAt: number | null,
    now: number,
    executor?: SqliteExecutor,
  ): void {
    ex(executor).run(
      "UPDATE routine_routines SET next_run_at = ?, updated_at = ? WHERE id = ?",
      nextRunAt,
      now,
      routineId,
    );
  }

  function getNextScheduledWakeAt(executor?: SqliteExecutor): number | null {
    const row = ex(executor).get(
      `SELECT MIN(next_run_at) AS next_at
       FROM routine_routines
       WHERE enabled = 1 AND next_run_at IS NOT NULL`,
    );
    const value = row?.["next_at"];
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }

  function listDueRoutines(
    kind: "schedule" | "condition",
    now: number,
    executor?: SqliteExecutor,
  ): RoutineSummary[] {
    const db = ex(executor);
    const rows = db.all(
      `SELECT * FROM routine_routines
       WHERE enabled = 1 AND trigger_kind = ? AND (next_run_at IS NULL OR next_run_at <= ?)
       ORDER BY COALESCE(next_run_at, 0) ASC`,
      kind,
      now,
    );
    return rows.map((row) => mapRoutineRow(row, db));
  }

  function resetAllConditionBaselines(now: number, executor?: SqliteExecutor): number {
    const res = ex(executor).run(
      `UPDATE routine_condition_states
       SET state = 'uninitialized', baseline_value = NULL, updated_at = ?`,
      now,
    );
    return res.changes;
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
    return raw ? mapWebhookRow(raw) : undefined;
  }

  function getWebhookEndpointByRoutineId(
    routineId: string,
    executor?: SqliteExecutor,
  ): WebhookEndpointRecord | undefined {
    const raw = ex(executor).get(
      "SELECT * FROM routine_webhook_endpoints WHERE routine_id = ?",
      routineId,
    );
    return raw ? mapWebhookRow(raw) : undefined;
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

  function consumeQueuedDeliveries(
    routineId: string | undefined,
    now: number,
    executor?: SqliteExecutor,
  ): InboundDeliveryRecord[] {
    const db = ex(executor);
    const records = listQueuedDeliveries(routineId, db);
    for (const rec of records) {
      markDeliveryStatus(rec.deliveryId, "processed", now, db);
    }
    return records;
  }

  function recordOutput(
    input: RoutineOutputRecord,
    executor?: SqliteExecutor,
  ): RoutineOutputRecord {
    const db = ex(executor);
    db.run(
      `INSERT INTO routine_outputs (
        id, routine_id, bot_id, turn_id, trigger_kind, trigger_summary,
        output_text, model_slot, tainted, push_suppressed_reason, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.id,
      input.routineId,
      input.botId,
      input.turnId,
      input.triggerKind,
      input.triggerSummary,
      input.outputText,
      input.modelSlot,
      input.tainted ? 1 : 0,
      input.pushSuppressedReason,
      input.createdAt,
    );
    return input;
  }

  function listRecentOutputs(
    routineId: string,
    limit = 3,
    executor?: SqliteExecutor,
  ): RoutineOutputRecord[] {
    const rows = ex(executor).all(
      `SELECT * FROM routine_outputs
       WHERE routine_id = ?
       ORDER BY created_at DESC
       LIMIT ?`,
      routineId,
      limit,
    );
    return rows.map((raw) => mapOutputRow(raw));
  }

  function isBotMuted(botId: string, executor?: SqliteExecutor): boolean {
    const row = ex(executor).get(
      "SELECT notifications_muted FROM routine_bot_preferences WHERE bot_id = ?",
      botId,
    );
    return Number(row?.["notifications_muted"] ?? 0) !== 0;
  }

  function setBotMuted(
    botId: string,
    muted: boolean,
    now: number,
    executor?: SqliteExecutor,
  ): boolean {
    ex(executor).run(
      `INSERT INTO routine_bot_preferences (bot_id, notifications_muted, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT (bot_id) DO UPDATE SET
         notifications_muted = excluded.notifications_muted,
         updated_at = excluded.updated_at`,
      botId,
      muted ? 1 : 0,
      now,
    );
    return muted;
  }

  function insertProposal(
    input: {
      readonly id: string;
      readonly botId: string;
      readonly cardId: string | null;
      readonly action: RoutineProposalAction;
      readonly targetRoutineId: string | null;
      readonly expectedVersion: number | null;
      readonly proposalJson: string;
      readonly now: number;
    },
    executor?: SqliteExecutor,
  ): RoutineProposalRecord {
    const db = ex(executor);
    db.run(
      `INSERT INTO routine_proposals (
        id, bot_id, card_id, action, target_routine_id, expected_version,
        proposal_json, status, stale_reason, created_at, settled_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)`,
      input.id,
      input.botId,
      input.cardId,
      input.action,
      input.targetRoutineId,
      input.expectedVersion,
      input.proposalJson,
      input.now,
    );
    const loaded = getProposalById(input.id, db);
    if (!loaded) throw new Error(`Inserted proposal "${input.id}" could not be reloaded.`);
    return loaded;
  }

  function attachProposalCardId(
    proposalId: string,
    cardId: string,
    executor?: SqliteExecutor,
  ): void {
    ex(executor).run("UPDATE routine_proposals SET card_id = ? WHERE id = ?", cardId, proposalId);
  }

  function getProposalById(
    proposalId: string,
    executor?: SqliteExecutor,
  ): RoutineProposalRecord | undefined {
    const raw = ex(executor).get("SELECT * FROM routine_proposals WHERE id = ?", proposalId);
    return raw ? mapProposalRow(raw) : undefined;
  }

  function getProposalByCardId(
    cardId: string,
    executor?: SqliteExecutor,
  ): RoutineProposalRecord | undefined {
    const raw = ex(executor).get("SELECT * FROM routine_proposals WHERE card_id = ?", cardId);
    return raw ? mapProposalRow(raw) : undefined;
  }

  function listPendingProposalsForRoutine(
    routineId: string,
    executor?: SqliteExecutor,
  ): RoutineProposalRecord[] {
    const rows = ex(executor).all(
      `SELECT * FROM routine_proposals
       WHERE target_routine_id = ? AND status = 'pending'`,
      routineId,
    );
    return rows.map((raw) => mapProposalRow(raw));
  }

  function settleProposal(
    proposalId: string,
    status: "applied" | "rejected" | "stale",
    now: number,
    staleReason?: string,
    executor?: SqliteExecutor,
  ): void {
    ex(executor).run(
      `UPDATE routine_proposals
       SET status = ?, stale_reason = ?, settled_at = ?
       WHERE id = ?`,
      status,
      staleReason ?? null,
      now,
      proposalId,
    );
  }

  return {
    sqlite,
    environmentId,
    listRoutines,
    getRoutine,
    insertRoutine,
    updateRoutine,
    deleteRoutine,
    deleteRoutinesForBot,
    markRoutineFired,
    setNextRunAt,
    getNextScheduledWakeAt,
    listDueRoutines,
    getConditionState,
    saveConditionState,
    resetAllConditionBaselines,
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
    consumeQueuedDeliveries,
    recordOutput,
    listRecentOutputs,
    isBotMuted,
    setBotMuted,
    insertProposal,
    attachProposalCardId,
    getProposalById,
    getProposalByCardId,
    listPendingProposalsForRoutine,
    settleProposal,
  };
}
