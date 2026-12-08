import { randomBytes, randomUUID } from "node:crypto";

import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  brainAdapterForCliKind,
  byokProviderIdSchema,
  cliSubscriptionKindSchema,
  codingCliChoiceSchema,
  maskApiKey,
  modelSlotTargetSchema,
  quotaWindowStatusSchema,
  type ByokProviderId,
  type CliSubscriptionKind,
  type CoalescedQuotaEvent,
  type CodingCliChoice,
  type DetectedCliAgent,
  type ModelCredentialSummary,
  type ModelSlotConfig,
  type ModelSlotTarget,
  type QuotaWindowState,
  type QuotaWindowStatus,
} from "../contract.ts";
import { openEnvelope, sealEnvelope } from "./envelope-crypto.ts";

const credentialRowSchema = z.object({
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

const slotRowSchema = z.object({
  scope_id: z.string(),
  brain_json: z.string(),
  routine_cheap_json: z.string(),
  default_coding_cli: codingCliChoiceSchema,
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

const cliDetectionRowSchema = z.object({
  id: cliSubscriptionKindSchema,
  binary: z.string(),
  display_name: z.string(),
  detected: z.number().int(),
  executable_path: z.string().nullable(),
  version: z.string().nullable(),
  updated_at: z.number().int(),
});

const stringArraySchema = z.array(z.string());
const payloadObjectSchema = z.record(z.string(), z.unknown());

function codingRunCommandForCli(id: CliSubscriptionKind): string {
  switch (id) {
    case "claude-code":
      return "claude";
    case "codex":
      return "codex";
    case "antigravity":
      return "agy";
  }
}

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

export interface UpsertSlotsStoreInput {
  readonly scopeId: string;
  readonly brain: ModelSlotTarget;
  readonly routineCheap: ModelSlotTarget;
  readonly defaultCodingCli: CodingCliChoice;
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
export interface ModelAccessStore {
  readonly sqlite: SqliteStore;
  readonly environmentId: string;
  listCredentials(executor?: SqliteExecutor): ModelCredentialSummary[];
  getCredential(id: string, executor?: SqliteExecutor): ModelCredentialSummary | undefined;
  upsertCredential(
    input: UpsertCredentialStoreInput,
    executor?: SqliteExecutor,
  ): ModelCredentialSummary;
  deleteCredential(id: string, executor?: SqliteExecutor): boolean;
  readDecryptedSecret(id: string, executor?: SqliteExecutor): string | undefined;

  getSlots(scopeId: string, executor?: SqliteExecutor): ModelSlotConfig | undefined;
  listSlots(executor?: SqliteExecutor): ModelSlotConfig[];
  upsertSlots(input: UpsertSlotsStoreInput, executor?: SqliteExecutor): ModelSlotConfig;

  listQuotaWindows(executor?: SqliteExecutor): QuotaWindowState[];
  getQuotaWindow(subscriptionKey: string, executor?: SqliteExecutor): QuotaWindowState | undefined;
  upsertQuotaWindow(
    input: UpsertQuotaWindowStoreInput,
    executor?: SqliteExecutor,
  ): QuotaWindowState;

  enqueueQuotaEvent(
    input: EnqueueQuotaEventStoreInput,
    executor?: SqliteExecutor,
  ): CoalescedQuotaEvent;
  listQueuedEvents(subscriptionKey?: string, executor?: SqliteExecutor): CoalescedQuotaEvent[];
  drainQueuedEvents(subscriptionKey: string, executor?: SqliteExecutor): CoalescedQuotaEvent[];

  listCliDetections(executor?: SqliteExecutor): DetectedCliAgent[];
  saveCliDetections(agents: readonly DetectedCliAgent[], executor?: SqliteExecutor): void;
}

function credentialAad(environmentId: string, credentialId: string): string {
  return `sigo:model-credential:v1:${environmentId}:${credentialId}`;
}

function mapCredentialRow(row: unknown): ModelCredentialSummary {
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

function mapSlotRow(row: unknown): ModelSlotConfig {
  const parsed = slotRowSchema.parse(row);
  return {
    scopeId: parsed.scope_id,
    brain: modelSlotTargetSchema.parse(JSON.parse(parsed.brain_json)),
    routineCheap: modelSlotTargetSchema.parse(JSON.parse(parsed.routine_cheap_json)),
    defaultCodingCli: parsed.default_coding_cli,
    updatedAt: parsed.updated_at,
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

function mapQuotaWindowRow(row: unknown, exec: SqliteExecutor): QuotaWindowState {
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

function mapQuotaQueueRow(row: unknown): CoalescedQuotaEvent {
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

function mapCliDetectionRow(row: unknown): DetectedCliAgent {
  const parsed = cliDetectionRowSchema.parse(row);
  return {
    id: parsed.id,
    binary: parsed.binary,
    displayName: parsed.display_name,
    detected: parsed.detected === 1,
    ...(parsed.executable_path !== null && { executablePath: parsed.executable_path }),
    ...(parsed.version !== null && { version: parsed.version }),
    brainAdapterKind: brainAdapterForCliKind(parsed.id),
    codingRunCommand: codingRunCommandForCli(parsed.id),
    updatedAt: parsed.updated_at,
  };
}

export function createModelAccessStore(
  sqlite: SqliteStore,
  environmentId: string,
  masterKey: Uint8Array,
): ModelAccessStore {
  function execOf(executor?: SqliteExecutor): SqliteExecutor {
    return executor ?? sqlite;
  }

  return {
    sqlite,
    environmentId,

    listCredentials(executor) {
      const rows = execOf(executor).all(
        "SELECT * FROM model_credentials WHERE environment_id = ? ORDER BY updated_at DESC, id ASC",
        environmentId,
      );
      return rows.map((row) => mapCredentialRow(row));
    },

    getCredential(id, executor) {
      const row = execOf(executor).get(
        "SELECT * FROM model_credentials WHERE id = ? AND environment_id = ?",
        id,
        environmentId,
      );
      return row ? mapCredentialRow(row) : undefined;
    },

    upsertCredential(input, executor) {
      const exec = execOf(executor);
      const id = input.id ?? `cred_${randomBytes(6).toString("hex")}`;
      const existing = exec.get(
        "SELECT created_at FROM model_credentials WHERE id = ? AND environment_id = ?",
        id,
        environmentId,
      );
      const existingCreatedAt = existing?.["created_at"];
      const createdAt = typeof existingCreatedAt === "number" ? existingCreatedAt : input.now;
      const keyHint = maskApiKey(input.apiKey);
      const encrypted = sealEnvelope(input.apiKey, masterKey, credentialAad(environmentId, id));

      exec.run(
        `INSERT INTO model_credentials (
          id, environment_id, label, provider, mode, base_url, model_id,
          key_hint, encrypted_key_json, verified_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          label = excluded.label,
          provider = excluded.provider,
          mode = excluded.mode,
          base_url = excluded.base_url,
          model_id = excluded.model_id,
          key_hint = excluded.key_hint,
          encrypted_key_json = excluded.encrypted_key_json,
          verified_at = excluded.verified_at,
          updated_at = excluded.updated_at`,
        id,
        environmentId,
        input.label,
        input.provider,
        input.mode,
        input.baseUrl ?? null,
        input.modelId,
        keyHint,
        encrypted,
        input.verifiedAt,
        createdAt,
        input.now,
      );
      const row = exec.get("SELECT * FROM model_credentials WHERE id = ?", id);
      if (!row) throw new Error(`Failed to persist model credential "${id}".`);
      return mapCredentialRow(row);
    },

    deleteCredential(id, executor) {
      const res = execOf(executor).run(
        "DELETE FROM model_credentials WHERE id = ? AND environment_id = ?",
        id,
        environmentId,
      );
      return res.changes > 0;
    },

    readDecryptedSecret(id, executor) {
      const row = execOf(executor).get(
        "SELECT * FROM model_credentials WHERE id = ? AND environment_id = ?",
        id,
        environmentId,
      );
      if (!row) return undefined;
      const parsed = credentialRowSchema.parse(row);
      return openEnvelope(parsed.encrypted_key_json, masterKey, credentialAad(environmentId, id));
    },

    getSlots(scopeId, executor) {
      const row = execOf(executor).get("SELECT * FROM model_slots WHERE scope_id = ?", scopeId);
      return row ? mapSlotRow(row) : undefined;
    },

    listSlots(executor) {
      return execOf(executor)
        .all("SELECT * FROM model_slots ORDER BY scope_id ASC")
        .map((row) => mapSlotRow(row));
    },

    upsertSlots(input, executor) {
      const exec = execOf(executor);
      exec.run(
        `INSERT INTO model_slots (scope_id, brain_json, routine_cheap_json, default_coding_cli, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(scope_id) DO UPDATE SET
           brain_json = excluded.brain_json,
           routine_cheap_json = excluded.routine_cheap_json,
           default_coding_cli = excluded.default_coding_cli,
           updated_at = excluded.updated_at`,
        input.scopeId,
        JSON.stringify(input.brain),
        JSON.stringify(input.routineCheap),
        input.defaultCodingCli,
        input.now,
      );
      const row = exec.get("SELECT * FROM model_slots WHERE scope_id = ?", input.scopeId);
      if (!row) throw new Error(`Failed to persist model slots for "${input.scopeId}".`);
      return mapSlotRow(row);
    },

    listQuotaWindows(executor) {
      const exec = execOf(executor);
      return exec
        .all("SELECT * FROM model_quota_windows ORDER BY updated_at DESC, subscription_key ASC")
        .map((row) => mapQuotaWindowRow(row, exec));
    },

    getQuotaWindow(subscriptionKey, executor) {
      const exec = execOf(executor);
      const row = exec.get(
        "SELECT * FROM model_quota_windows WHERE subscription_key = ?",
        subscriptionKey,
      );
      return row ? mapQuotaWindowRow(row, exec) : undefined;
    },

    upsertQuotaWindow(input, executor) {
      const exec = execOf(executor);
      const dedupedBots = Array.from(new Set(input.affectedBotIds)).sort();
      exec.run(
        `INSERT INTO model_quota_windows (
          subscription_key, environment_id, status, exhausted_at, resets_at,
          probe_count, reason, affected_bot_ids_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(subscription_key) DO UPDATE SET
          status = excluded.status,
          exhausted_at = excluded.exhausted_at,
          resets_at = excluded.resets_at,
          probe_count = excluded.probe_count,
          reason = excluded.reason,
          affected_bot_ids_json = excluded.affected_bot_ids_json,
          updated_at = excluded.updated_at`,
        input.subscriptionKey,
        environmentId,
        input.status,
        input.exhaustedAt,
        input.resetsAt,
        input.probeCount,
        input.reason,
        JSON.stringify(dedupedBots),
        input.now,
      );
      const row = exec.get(
        "SELECT * FROM model_quota_windows WHERE subscription_key = ?",
        input.subscriptionKey,
      );
      if (!row) throw new Error(`Failed to persist quota window "${input.subscriptionKey}".`);
      return mapQuotaWindowRow(row, exec);
    },

    enqueueQuotaEvent(input, executor) {
      const exec = execOf(executor);
      const id = `qev_${randomUUID().slice(0, 12)}`;
      exec.run(
        `INSERT INTO model_quota_queue (
          id, subscription_key, target_key, bot_id, task_id, routine_id,
          source, entity_key, latest_payload_json, event_count, first_seen_at, last_seen_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        ON CONFLICT(subscription_key, target_key, source, entity_key) DO UPDATE SET
          latest_payload_json = excluded.latest_payload_json,
          event_count = model_quota_queue.event_count + 1,
          last_seen_at = excluded.last_seen_at`,
        id,
        input.subscriptionKey,
        input.targetKey,
        input.botId,
        input.taskId ?? null,
        input.routineId ?? null,
        input.source,
        input.entityKey,
        JSON.stringify(input.payload),
        input.now,
        input.now,
      );
      const row = exec.get(
        `SELECT * FROM model_quota_queue
         WHERE subscription_key = ? AND target_key = ? AND source = ? AND entity_key = ?`,
        input.subscriptionKey,
        input.targetKey,
        input.source,
        input.entityKey,
      );
      if (!row) throw new Error("Failed to read coalesced quota event row.");
      return mapQuotaQueueRow(row);
    },

    listQueuedEvents(subscriptionKey, executor) {
      const exec = execOf(executor);
      const rows = subscriptionKey
        ? exec.all(
            "SELECT * FROM model_quota_queue WHERE subscription_key = ? ORDER BY first_seen_at ASC",
            subscriptionKey,
          )
        : exec.all("SELECT * FROM model_quota_queue ORDER BY first_seen_at ASC");
      return rows.map((row) => mapQuotaQueueRow(row));
    },

    drainQueuedEvents(subscriptionKey, executor) {
      const exec = execOf(executor);
      const rows = exec
        .all(
          "SELECT * FROM model_quota_queue WHERE subscription_key = ? ORDER BY first_seen_at ASC",
          subscriptionKey,
        )
        .map((row) => mapQuotaQueueRow(row));
      exec.run("DELETE FROM model_quota_queue WHERE subscription_key = ?", subscriptionKey);
      return rows;
    },

    listCliDetections(executor) {
      return execOf(executor)
        .all("SELECT * FROM model_cli_detections ORDER BY id ASC")
        .map((row) => mapCliDetectionRow(row));
    },

    saveCliDetections(agents, executor) {
      const exec = execOf(executor);
      for (const agent of agents) {
        exec.run(
          `INSERT INTO model_cli_detections (
            id, binary, display_name, detected, executable_path, version, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            binary = excluded.binary,
            display_name = excluded.display_name,
            detected = excluded.detected,
            executable_path = excluded.executable_path,
            version = excluded.version,
            updated_at = excluded.updated_at`,
          agent.id,
          agent.binary,
          agent.displayName,
          agent.detected ? 1 : 0,
          agent.executablePath ?? null,
          agent.version ?? null,
          agent.updatedAt,
        );
      }
    },
  };
}
