import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  brainAdapterForCliKind,
  byokProviderIdSchema,
  cliSubscriptionKindSchema,
  hostRuntimeStatusSchema,
  modelSlotTargetSchema,
  quotaWindowStatusSchema,
  type ByokProviderId,
  type CoalescedQuotaEvent,
  type DetectedCliAgent,
  type ModelCredentialSummary,
  type ModelSlotConfig,
  type ModelSlotTarget,
  type QuotaWindowState,
  type QuotaWindowStatus,
} from "../contract.ts";

export interface CredentialRow {
  readonly id: string;
  readonly environment_id: string;
  readonly label: string;
  readonly provider: ByokProviderId;
  readonly mode: "byok_api" | "custom_https";
  readonly base_url: string | null;
  readonly model_id: string;
  readonly key_hint: string;
  readonly encrypted_key_json: string;
  readonly verified_at: number | null;
  readonly created_at: number;
  readonly updated_at: number;
}

export interface BotModelRow {
  readonly bot_id: string;
  readonly brain_json: string;
  readonly routine_cheap_json: string | null;
  readonly updated_at: number;
}

export interface QuotaWindowRow {
  readonly subscription_key: string;
  readonly environment_id: string;
  readonly status: QuotaWindowStatus;
  readonly exhausted_at: number | null;
  readonly resets_at: number | null;
  readonly probe_count: number;
  readonly reason: string | null;
  readonly affected_bot_ids_json: string;
  readonly updated_at: number;
}

export const credentialRowSchema: z.ZodType<CredentialRow> = z.object({
  id: z.string(),
  environment_id: z.string(),
  label: z.string(),
  provider: byokProviderIdSchema,
  mode: z.enum(["byok_api", "custom_https"]),
  base_url: z.string().nullable(),
  model_id: z.string(),
  key_hint: z.string(),
  encrypted_key_json: z.string(),
  verified_at: z.number().int().nullable(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
});

export const botModelRowSchema: z.ZodType<BotModelRow> = z.object({
  bot_id: z.string(),
  brain_json: z.string(),
  routine_cheap_json: z.string().nullable(),
  updated_at: z.number().int(),
});

export const quotaWindowRowSchema: z.ZodType<QuotaWindowRow> = z.object({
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

export interface UpsertCredentialStoreInput {
  readonly id?: string | undefined;
  readonly label: string;
  readonly provider: ByokProviderId;
  readonly mode: "byok_api" | "custom_https";
  readonly apiKey: string;
  readonly baseUrl?: string | undefined;
  readonly modelId: string;
  readonly verifiedAt: number | null;
  readonly now: number;
}

export interface UpsertBotModelStoreInput {
  readonly botId: string;
  readonly brain: ModelSlotTarget;
  /** The Routine model the owner set on its own; omitted, Routines follow the Bot model. */
  readonly routineCheap?: ModelSlotTarget | undefined;
  readonly now: number;
}

export interface UpsertQuotaWindowStoreInput {
  readonly subscriptionKey: string;
  readonly status: QuotaWindowStatus;
  readonly exhaustedAt: number | null;
  readonly resetsAt: number | null;
  readonly probeCount: number;
  readonly reason: string | null;
  readonly affectedBotIds: readonly string[];
  readonly now: number;
}

export interface EnqueueQuotaEventStoreInput {
  readonly subscriptionKey: string;
  readonly targetKey: string;
  readonly botId: string;
  readonly taskId?: string | undefined;
  readonly routineId?: string | undefined;
  readonly source: string;
  readonly entityKey: string;
  readonly payload: Record<string, unknown>;
  readonly now: number;
}

/** Authoritative SQLite store for `@sigo/model-access` tables in `bots.sqlite`. */

export function credentialAad(environmentId: string, credentialId: string): string {
  return `sigo:model-credential:v1:${environmentId}:${credentialId}`;
}

export function mapCredentialRow(row: unknown): ModelCredentialSummary {
  const parsed = credentialRowSchema.parse(row);
  return {
    id: parsed.id,
    environmentId: parsed.environment_id,
    label: parsed.label,
    provider: parsed.provider,
    mode: parsed.mode,
    ...(parsed.base_url !== null && { baseUrl: parsed.base_url }),
    modelId: parsed.model_id,
    keyHint: parsed.key_hint,
    verifiedAt: parsed.verified_at,
    createdAt: parsed.created_at,
    updatedAt: parsed.updated_at,
  };
}

export function mapBotModelRow(row: unknown): ModelSlotConfig {
  const parsed = botModelRowSchema.parse(row);
  const brain = modelSlotTargetSchema.parse(JSON.parse(parsed.brain_json));
  return {
    botId: parsed.bot_id,
    brain,
    routineCheap: routineOverrideOf(parsed) ?? brain,
    updatedAt: parsed.updated_at,
  };
}

export function routineOverrideOf(
  row: z.infer<typeof botModelRowSchema>,
): ModelSlotTarget | undefined {
  return row.routine_cheap_json === null
    ? undefined
    : modelSlotTargetSchema.parse(JSON.parse(row.routine_cheap_json));
}

export function countQueuedForSubscription(subscriptionKey: string, exec: SqliteExecutor): number {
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
