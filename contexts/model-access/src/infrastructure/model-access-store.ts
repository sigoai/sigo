import { randomBytes, randomUUID } from "node:crypto";

import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  brainAdapterForCliKind,
  byokProviderIdSchema,
  cliSubscriptionKindSchema,
  extractKeyLast4,
  hostRuntimeStatusSchema,
  maskApiKey,
  modelCredentialStatusSchema,
  modelProviderProtocolSchema,
  modelSlotTargetSchema,
  providerEndpointRegionSchema,
  quotaWindowStatusSchema,
  type ByokProviderId,
  type CoalescedQuotaEvent,
  type DetectedCliAgent,
  type ModelCredentialStatus,
  type ModelCredentialSummary,
  type ModelProviderProtocol,
  type ModelSlotConfig,
  type ModelSlotTarget,
  type ProviderEndpointRegion,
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
  key_last4: z.string(),
  status: modelCredentialStatusSchema,
  checked_at: z.number().int().nullable(),
  region: providerEndpointRegionSchema.nullable(),
  protocol: modelProviderProtocolSchema.nullable(),
  encrypted_key_json: z.string(),
  verified_at: z.number().int().nullable(),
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

export interface UpsertCredentialStoreInput {
  readonly id?: string | undefined;
  readonly label: string;
  readonly provider: ByokProviderId;
  readonly mode: "byok_api" | "custom_https";
  readonly apiKey: string;
  readonly baseUrl?: string | undefined;
  readonly modelId: string;
  readonly status?: ModelCredentialStatus | undefined;
  readonly checkedAt?: number | null | undefined;
  readonly region?: ProviderEndpointRegion | undefined;
  readonly protocol?: ModelProviderProtocol | undefined;
  readonly verifiedAt: number | null;
  readonly now: number;
}

export interface ReplaceCredentialSecretStoreInput {
  readonly id: string;
  readonly apiKey: string;
  readonly status: ModelCredentialStatus;
  readonly checkedAt: number;
  readonly verifiedAt: number;
  readonly region?: ProviderEndpointRegion | undefined;
  readonly now: number;
}

export interface UpdateCredentialCheckStatusStoreInput {
  readonly id: string;
  readonly status: ModelCredentialStatus;
  readonly checkedAt: number;
  readonly verifiedAt?: number | null | undefined;
  readonly region?: ProviderEndpointRegion | undefined;
  readonly now: number;
}

export type DisconnectCredentialStoreResult =
  | { readonly kind: "not_found" }
  | { readonly kind: "in_use"; readonly botIds: readonly string[] }
  | { readonly kind: "disconnected"; readonly updatedBotIds: readonly string[] };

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
export interface ModelAccessStore {
  readonly sqlite: SqliteStore;
  readonly environmentId: string;
  listCredentials(executor?: SqliteExecutor): ModelCredentialSummary[];
  getCredential(id: string, executor?: SqliteExecutor): ModelCredentialSummary | undefined;
  upsertCredential(
    input: UpsertCredentialStoreInput,
    executor?: SqliteExecutor,
  ): ModelCredentialSummary;
  /** Atomically replace an existing credential's encrypted key and verification metadata. */
  replaceCredentialSecret(
    input: ReplaceCredentialSecretStoreInput,
    executor?: SqliteExecutor,
  ): ModelCredentialSummary | undefined;
  /** Update status and check timestamps after a live recheck without modifying the secret. */
  updateCredentialCheckStatus(
    input: UpdateCredentialCheckStatusStoreInput,
    executor?: SqliteExecutor,
  ): ModelCredentialSummary | undefined;
  /**
   * Atomically rewire affected Bot models to `replacement` (when provided) and delete the
   * credential in a single SQLite transaction. Returns `in_use` if Bots use it without a replacement.
   */
  disconnectCredential(input: {
    readonly credentialId: string;
    readonly replacement?: ModelSlotTarget | undefined;
    readonly now: number;
  }): DisconnectCredentialStoreResult;
  deleteCredential(id: string, executor?: SqliteExecutor): boolean;
  readDecryptedSecret(id: string, executor?: SqliteExecutor): string | undefined;

  /** The Bot model, with `routineCheap` resolved to the Bot model when no Routine model was set. */
  getBotModel(botId: string, executor?: SqliteExecutor): ModelSlotConfig | undefined;
  /** The Routine model the owner set on its own, or `undefined` while Routines follow the Bot model. */
  getRoutineModelOverride(botId: string, executor?: SqliteExecutor): ModelSlotTarget | undefined;
  listBotModels(executor?: SqliteExecutor): ModelSlotConfig[];
  upsertBotModel(input: UpsertBotModelStoreInput, executor?: SqliteExecutor): ModelSlotConfig;
  deleteBotModel(botId: string, executor?: SqliteExecutor): boolean;
  /** Update a saved credential's health status and check timestamp (ADR-0070). */
  updateCredentialStatus(
    id: string,
    status: ModelCredentialStatus,
    checkedAt?: number | null,
    executor?: SqliteExecutor,
  ): { readonly updated: boolean; readonly changed: boolean };
  /** Mark a saved credential as rejected by its provider; saving it again clears the mark. */
  markCredentialRejected(id: string, executor?: SqliteExecutor): boolean;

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
    keyLast4: parsed.key_last4,
    status: parsed.status,
    checkedAt: parsed.checked_at,
    ...(parsed.region !== null && { region: parsed.region }),
    ...(parsed.protocol !== null && { protocol: parsed.protocol }),
    verifiedAt: parsed.verified_at,
    createdAt: parsed.created_at,
    updatedAt: parsed.updated_at,
  };
}

function mapBotModelRow(row: unknown): ModelSlotConfig {
  const parsed = botModelRowSchema.parse(row);
  const brain = modelSlotTargetSchema.parse(JSON.parse(parsed.brain_json));
  return {
    botId: parsed.bot_id,
    brain,
    routineCheap: routineOverrideOf(parsed) ?? brain,
    updatedAt: parsed.updated_at,
  };
}

function routineOverrideOf(row: z.infer<typeof botModelRowSchema>): ModelSlotTarget | undefined {
  return row.routine_cheap_json === null
    ? undefined
    : modelSlotTargetSchema.parse(JSON.parse(row.routine_cheap_json));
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

function mapHostRuntimeRow(row: unknown): DetectedCliAgent {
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
      const keyLast4 = extractKeyLast4(input.apiKey);
      const status: ModelCredentialStatus =
        input.status ?? (input.verifiedAt === null ? "invalid_key" : "ok");
      const checkedAt = input.checkedAt !== undefined ? input.checkedAt : input.verifiedAt;
      const encrypted = sealEnvelope(input.apiKey, masterKey, credentialAad(environmentId, id));

      exec.run(
        `INSERT INTO model_credentials (
          id, environment_id, label, provider, mode, base_url, model_id,
          key_hint, key_last4, status, checked_at, region, protocol,
          encrypted_key_json, verified_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          label = excluded.label,
          provider = excluded.provider,
          mode = excluded.mode,
          base_url = excluded.base_url,
          model_id = excluded.model_id,
          key_hint = excluded.key_hint,
          key_last4 = excluded.key_last4,
          status = excluded.status,
          checked_at = excluded.checked_at,
          region = excluded.region,
          protocol = excluded.protocol,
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
        keyLast4,
        status,
        checkedAt,
        input.region ?? null,
        input.protocol ?? null,
        encrypted,
        input.verifiedAt,
        createdAt,
        input.now,
      );
      const row = exec.get("SELECT * FROM model_credentials WHERE id = ?", id);
      if (!row) throw new Error(`Failed to persist model credential "${id}".`);
      return mapCredentialRow(row);
    },

    replaceCredentialSecret(input, executor) {
      const exec = execOf(executor);
      const existing = exec.get(
        "SELECT region FROM model_credentials WHERE id = ? AND environment_id = ?",
        input.id,
        environmentId,
      );
      if (!existing) return undefined;
      const keyHint = maskApiKey(input.apiKey);
      const keyLast4 = extractKeyLast4(input.apiKey);
      const encrypted = sealEnvelope(
        input.apiKey,
        masterKey,
        credentialAad(environmentId, input.id),
      );
      const nextRegion =
        input.region !== undefined
          ? input.region
          : typeof existing["region"] === "string"
            ? existing["region"]
            : null;
      exec.run(
        `UPDATE model_credentials
         SET key_hint = ?,
             key_last4 = ?,
             status = ?,
             checked_at = ?,
             verified_at = ?,
             region = ?,
             encrypted_key_json = ?,
             updated_at = ?
         WHERE id = ? AND environment_id = ?`,
        keyHint,
        keyLast4,
        input.status,
        input.checkedAt,
        input.verifiedAt,
        nextRegion,
        encrypted,
        input.now,
        input.id,
        environmentId,
      );
      const row = exec.get(
        "SELECT * FROM model_credentials WHERE id = ? AND environment_id = ?",
        input.id,
        environmentId,
      );
      return row ? mapCredentialRow(row) : undefined;
    },

    updateCredentialCheckStatus(input, executor) {
      const exec = execOf(executor);
      const existing = exec.get(
        "SELECT verified_at, region FROM model_credentials WHERE id = ? AND environment_id = ?",
        input.id,
        environmentId,
      );
      if (!existing) return undefined;
      const nextVerifiedAt =
        input.verifiedAt !== undefined
          ? input.verifiedAt
          : typeof existing["verified_at"] === "number"
            ? existing["verified_at"]
            : null;
      const nextRegion =
        input.region !== undefined
          ? input.region
          : typeof existing["region"] === "string"
            ? existing["region"]
            : null;
      exec.run(
        `UPDATE model_credentials
         SET status = ?,
             checked_at = ?,
             verified_at = ?,
             region = ?,
             updated_at = ?
         WHERE id = ? AND environment_id = ?`,
        input.status,
        input.checkedAt,
        nextVerifiedAt,
        nextRegion,
        input.now,
        input.id,
        environmentId,
      );
      const row = exec.get(
        "SELECT * FROM model_credentials WHERE id = ? AND environment_id = ?",
        input.id,
        environmentId,
      );
      return row ? mapCredentialRow(row) : undefined;
    },

    disconnectCredential(input) {
      return sqlite.transaction((tx): DisconnectCredentialStoreResult => {
        const existing = tx.get(
          "SELECT id FROM model_credentials WHERE id = ? AND environment_id = ?",
          input.credentialId,
          environmentId,
        );
        if (!existing) return { kind: "not_found" };

        const rawRows = tx.all("SELECT * FROM model_bot_models ORDER BY bot_id ASC");
        const affected: Array<{
          readonly botId: string;
          readonly brain: ModelSlotTarget;
          readonly routineOverride: ModelSlotTarget | undefined;
        }> = [];

        for (const rawRow of rawRows) {
          const parsed = botModelRowSchema.parse(rawRow);
          const brain = modelSlotTargetSchema.parse(JSON.parse(parsed.brain_json));
          const routineOverride = routineOverrideOf(parsed);
          const usesInBrain = brain.credentialId === input.credentialId;
          const usesInRoutine = routineOverride?.credentialId === input.credentialId;
          if (usesInBrain || usesInRoutine) {
            affected.push({ botId: parsed.bot_id, brain, routineOverride });
          }
        }

        if (affected.length > 0 && input.replacement === undefined) {
          return { kind: "in_use", botIds: affected.map((item) => item.botId) };
        }

        const updatedBotIds: string[] = [];
        if (input.replacement !== undefined) {
          for (const item of affected) {
            const nextBrain =
              item.brain.credentialId === input.credentialId ? input.replacement : item.brain;
            const nextRoutine =
              item.routineOverride?.credentialId === input.credentialId
                ? input.replacement
                : item.routineOverride;
            tx.run(
              `UPDATE model_bot_models
               SET brain_json = ?,
                   routine_cheap_json = ?,
                   updated_at = ?
               WHERE bot_id = ?`,
              JSON.stringify(nextBrain),
              nextRoutine === undefined ? null : JSON.stringify(nextRoutine),
              input.now,
              item.botId,
            );
            updatedBotIds.push(item.botId);
          }
        }

        tx.run(
          "DELETE FROM model_credentials WHERE id = ? AND environment_id = ?",
          input.credentialId,
          environmentId,
        );
        return { kind: "disconnected", updatedBotIds };
      });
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

    getBotModel(botId, executor) {
      const row = execOf(executor).get("SELECT * FROM model_bot_models WHERE bot_id = ?", botId);
      return row ? mapBotModelRow(row) : undefined;
    },

    getRoutineModelOverride(botId, executor) {
      const row = execOf(executor).get("SELECT * FROM model_bot_models WHERE bot_id = ?", botId);
      return row ? routineOverrideOf(botModelRowSchema.parse(row)) : undefined;
    },

    listBotModels(executor) {
      return execOf(executor)
        .all("SELECT * FROM model_bot_models ORDER BY bot_id ASC")
        .map((row) => mapBotModelRow(row));
    },

    upsertBotModel(input, executor) {
      const exec = execOf(executor);
      exec.run(
        `INSERT INTO model_bot_models (bot_id, brain_json, routine_cheap_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(bot_id) DO UPDATE SET
           brain_json = excluded.brain_json,
           routine_cheap_json = excluded.routine_cheap_json,
           updated_at = excluded.updated_at`,
        input.botId,
        JSON.stringify(input.brain),
        input.routineCheap === undefined ? null : JSON.stringify(input.routineCheap),
        input.now,
      );
      const row = exec.get("SELECT * FROM model_bot_models WHERE bot_id = ?", input.botId);
      if (!row) throw new Error(`Failed to persist the Bot model for "${input.botId}".`);
      return mapBotModelRow(row);
    },

    deleteBotModel(botId, executor) {
      return (
        execOf(executor).run("DELETE FROM model_bot_models WHERE bot_id = ?", botId).changes > 0
      );
    },

    updateCredentialStatus(id, status, checkedAt, executor) {
      const exec = execOf(executor);
      const existing = exec.get(
        "SELECT status, checked_at, verified_at, updated_at FROM model_credentials WHERE id = ? AND environment_id = ?",
        id,
        environmentId,
      );
      if (!existing) return { updated: false, changed: false };
      const previousStatus = modelCredentialStatusSchema.parse(existing["status"]);
      const previousCheckedAt =
        typeof existing["checked_at"] === "number" ? existing["checked_at"] : null;
      const previousVerifiedAt =
        typeof existing["verified_at"] === "number" ? existing["verified_at"] : null;
      const previousUpdatedAt =
        typeof existing["updated_at"] === "number" ? existing["updated_at"] : Date.now();
      const nextCheckedAt = checkedAt === undefined ? previousCheckedAt : checkedAt;
      const nextVerifiedAt =
        status === "invalid_key"
          ? null
          : status === "ok"
            ? (previousVerifiedAt ?? nextCheckedAt ?? Date.now())
            : previousVerifiedAt;
      const nextUpdatedAt = nextCheckedAt ?? previousUpdatedAt;
      const changed =
        previousStatus !== status ||
        (status === "invalid_key" && previousVerifiedAt !== null) ||
        (status === "ok" && previousVerifiedAt === null);

      const res = exec.run(
        "UPDATE model_credentials SET status = ?, checked_at = ?, verified_at = ?, updated_at = ? WHERE id = ? AND environment_id = ?",
        status,
        nextCheckedAt,
        nextVerifiedAt,
        nextUpdatedAt,
        id,
        environmentId,
      );
      return { updated: res.changes > 0, changed: res.changes > 0 && changed };
    },

    markCredentialRejected(id, executor) {
      return this.updateCredentialStatus(id, "invalid_key", undefined, executor).updated;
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
        .all("SELECT * FROM model_host_runtimes ORDER BY agent_id ASC")
        .map((row) => mapHostRuntimeRow(row));
    },

    saveCliDetections(agents, executor) {
      const exec = execOf(executor);
      for (const agent of agents) {
        exec.run(
          `INSERT INTO model_host_runtimes (
            agent_id, binary, display_name, status, executable_path, version, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(agent_id) DO UPDATE SET
            binary = excluded.binary,
            display_name = excluded.display_name,
            status = excluded.status,
            executable_path = excluded.executable_path,
            version = excluded.version,
            updated_at = excluded.updated_at`,
          agent.id,
          agent.binary,
          agent.displayName,
          agent.status,
          agent.executablePath ?? null,
          agent.version ?? null,
          agent.updatedAt,
        );
      }
    },
  };
}
