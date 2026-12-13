import { z } from "zod";

import {
  conditionStateKindSchema,
  conditionStateSnapshotSchema,
  routineModelSlotSchema,
  routineOutputRecordSchema,
  routineTriggerKindSchema,
  type ConditionStateSnapshot,
  type RoutineModelSlot,
  type RoutineOutputRecord,
  type RoutineProposalAction,
  type RoutineTrigger,
} from "../contract.ts";
import type { RoutineVault } from "./vault.ts";

export interface RoutineRow {
  readonly id: string;
  readonly environment_id: string;
  readonly bot_id: string;
  readonly name: string;
  readonly instructions: string;
  readonly trigger_kind: "schedule" | "condition" | "webhook";
  readonly trigger_json: string;
  readonly model_slot: RoutineModelSlot;
  readonly enabled: number;
  readonly cooldown_ms: number;
  readonly last_notified_at: number | null;
  readonly last_fired_at: number | null;
  readonly next_run_at: number | null;
  readonly version: number;
  readonly created_at: number;
  readonly updated_at: number;
}

export const routineRowSchema: z.ZodType<RoutineRow> = z.object({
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

export function mapConditionRow(raw: unknown): ConditionStateSnapshot {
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

export function mapDeliveryRow(raw: unknown): InboundDeliveryRecord {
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

export function mapOutputRow(raw: unknown): RoutineOutputRecord {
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

export function mapProposalRow(raw: unknown): RoutineProposalRecord {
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

export function mapWebhookRow(vault: RoutineVault, raw: unknown): WebhookEndpointRecord {
  const row = webhookEndpointRowSchema.parse(raw);
  const hmacSecret = row.hmac_secret_enc !== null ? vault.decrypt(row.hmac_secret_enc) : undefined;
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
