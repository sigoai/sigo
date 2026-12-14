import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  brainAdapterForCliKind,
  byokProviderIdSchema,
  cliSubscriptionKindSchema,
  hostRuntimeStatusSchema,
  modelCredentialStatusSchema,
  modelProviderProtocolSchema,
  modelSlotTargetSchema,
  providerEndpointRegionSchema,
  quotaWindowStatusSchema,
  type ByokProviderId,
  type CoalescedQuotaEvent,
  type DetectedCliAgent,
  type ModelCredentialSummary,
  type ModelSlotConfig,
  type ModelSlotTarget,
  type QuotaWindowState,
} from "../contract.ts";

const SQLITE_CONSTRAINT_UNIQUE = 2067;

/** Raised when saving a listed-provider credential collides with the per-environment unique index. */
export class ProviderCredentialConflictError extends Error {
  readonly provider: ByokProviderId;

  constructor(provider: ByokProviderId) {
    super(`A credential for "${provider}" already exists on this environment.`);
    this.name = "ProviderCredentialConflictError";
    this.provider = provider;
  }
}

export function isSqliteUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = Reflect.get(error, "code");
  const errcode = Reflect.get(error, "errcode");
  return code === "ERR_SQLITE_ERROR" && errcode === SQLITE_CONSTRAINT_UNIQUE;
}

export function credentialAad(environmentId: string, credentialId: string): string {
  return `sigo:model-credential:v1:${environmentId}:${credentialId}`;
}

const credentialRowSchema = z.object({
  id: z.string(),
  environment_id: z.string(),
  provider: byokProviderIdSchema,
  mode: z.enum(["byok_api", "custom_https"]),
  base_url: z.string().nullable(),
  key_last4: z.string(),
  status: modelCredentialStatusSchema,
  checked_at: z.number().int().nullable(),
  region: providerEndpointRegionSchema.nullable(),
  protocol: modelProviderProtocolSchema.nullable(),
  encrypted_key_json: z.string(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
});

const botModelRowSchema = z.object({
  bot_id: z.string(),
  brain_json: z.string(),
  routine_cheap_json: z.string().nullable(),
  updated_at: z.number().int(),
});

const quotaWindowRowSchema = z.object({
  subscription_key: z.string(),
  environment_id: z.string(),
  status: quotaWindowStatusSchema,
  exhausted_at: z.number().int().nullable(),
  resets_at: z.number().int().nullable(),
  probe_count: z.number().int(),
  reason: z.string().nullable(),
  affected_bot_ids_json: z.string(),
  updated_at: z.number().int(),
});

const quotaQueueRowSchema = z.object({
  id: z.string(),
  subscription_key: z.string(),
  target_key: z.string(),
  bot_id: z.string(),
  task_id: z.string().nullable(),
  routine_id: z.string().nullable(),
  source: z.string(),
  entity_key: z.string(),
  latest_payload_json: z.string(),
  event_count: z.number().int(),
  first_seen_at: z.number().int(),
  last_seen_at: z.number().int(),
});

const hostRuntimeRowSchema = z.object({
  agent_id: cliSubscriptionKindSchema,
  binary: z.string(),
  display_name: z.string(),
  status: hostRuntimeStatusSchema,
  executable_path: z.string().nullable(),
  version: z.string().nullable(),
  updated_at: z.number().int(),
});

const stringArraySchema = z.array(z.string());
const payloadObjectSchema = z.record(z.string(), z.unknown());

export function mapCredentialRow(row: unknown): ModelCredentialSummary {
  const parsed = credentialRowSchema.parse(row);
  return {
    id: parsed.id,
    environmentId: parsed.environment_id,
    provider: parsed.provider,
    mode: parsed.mode,
    ...(parsed.base_url !== null && { baseUrl: parsed.base_url }),
    keyLast4: parsed.key_last4,
    status: parsed.status,
    checkedAt: parsed.checked_at,
    ...(parsed.region !== null && { region: parsed.region }),
    ...(parsed.protocol !== null && { protocol: parsed.protocol }),
    createdAt: parsed.created_at,
    updatedAt: parsed.updated_at,
  };
}

export function parseCredentialEncryptedKey(row: unknown): string {
  return credentialRowSchema.parse(row).encrypted_key_json;
}

export interface ParsedBotModelRow {
  readonly botId: string;
  readonly brain: ModelSlotTarget;
  readonly routineOverride: ModelSlotTarget | undefined;
  readonly updatedAt: number;
}

export function parseBotModelRow(row: unknown): ParsedBotModelRow {
  const parsed = botModelRowSchema.parse(row);
  return {
    botId: parsed.bot_id,
    brain: modelSlotTargetSchema.parse(JSON.parse(parsed.brain_json)),
    routineOverride:
      parsed.routine_cheap_json === null
        ? undefined
        : modelSlotTargetSchema.parse(JSON.parse(parsed.routine_cheap_json)),
    updatedAt: parsed.updated_at,
  };
}

export function mapBotModelRow(row: unknown): ModelSlotConfig {
  const parsed = parseBotModelRow(row);
  return {
    botId: parsed.botId,
    brain: parsed.brain,
    routineCheap: parsed.routineOverride ?? parsed.brain,
    updatedAt: parsed.updatedAt,
  };
}

function countQueuedForSubscription(subscriptionKey: string, exec: SqliteExecutor): number {
  const row = exec.get(
    "SELECT COALESCE(SUM(event_count), 0) AS total FROM model_quota_queue WHERE subscription_key = ?",
    subscriptionKey,
  );
  const total = row?.["total"];
  return typeof total === "number" ? total : 0;
}

export function mapQuotaWindowRow(row: unknown, exec: SqliteExecutor): QuotaWindowState {
  const parsed = quotaWindowRowSchema.parse(row);
  const affectedBotIds = stringArraySchema.parse(JSON.parse(parsed.affected_bot_ids_json));
  return {
    subscriptionKey: parsed.subscription_key,
    environmentId: parsed.environment_id,
    status: parsed.status,
    exhaustedAt: parsed.exhausted_at,
    resetsAt: parsed.resets_at,
    probeCount: parsed.probe_count,
    reason: parsed.reason,
    affectedBotIds,
    queuedCount: countQueuedForSubscription(parsed.subscription_key, exec),
    updatedAt: parsed.updated_at,
  };
}

export function mapQuotaQueueRow(row: unknown): CoalescedQuotaEvent {
  const parsed = quotaQueueRowSchema.parse(row);
  return {
    id: parsed.id,
    subscriptionKey: parsed.subscription_key,
    targetKey: parsed.target_key,
    botId: parsed.bot_id,
    ...(parsed.task_id !== null && { taskId: parsed.task_id }),
    ...(parsed.routine_id !== null && { routineId: parsed.routine_id }),
    source: parsed.source,
    entityKey: parsed.entity_key,
    latestPayload: payloadObjectSchema.parse(JSON.parse(parsed.latest_payload_json)),
    eventCount: parsed.event_count,
    firstSeenAt: parsed.first_seen_at,
    lastSeenAt: parsed.last_seen_at,
  };
}

export function mapHostRuntimeRow(row: unknown): DetectedCliAgent {
  const parsed = hostRuntimeRowSchema.parse(row);
  return {
    id: parsed.agent_id,
    binary: parsed.binary,
    displayName: parsed.display_name,
    detected: parsed.status !== "not_found",
    status: parsed.status,
    ...(parsed.executable_path !== null && { executablePath: parsed.executable_path }),
    ...(parsed.version !== null && { version: parsed.version }),
    brainAdapterKind: brainAdapterForCliKind(parsed.agent_id),
    codingRunCommand: parsed.binary,
    updatedAt: parsed.updated_at,
  };
}
