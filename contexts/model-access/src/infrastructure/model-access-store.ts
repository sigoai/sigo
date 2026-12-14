import { randomUUID } from "node:crypto";

import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import type {
  CoalescedQuotaEvent,
  DetectedCliAgent,
  ModelSlotConfig,
  ModelSlotTarget,
  QuotaWindowState,
  QuotaWindowStatus,
} from "../contract.ts";
import {
  createCredentialStoreMethods,
  type CredentialStoreMethods,
  type DisconnectCredentialStoreResult,
  type ReplaceCredentialSecretStoreInput,
  type SaveCredentialStoreInput,
  type UpdateCredentialCheckStatusStoreInput,
} from "./model-access-store-credentials.ts";
import {
  ProviderCredentialConflictError,
  mapBotModelRow,
  mapHostRuntimeRow,
  mapQuotaQueueRow,
  mapQuotaWindowRow,
  parseBotModelRow,
} from "./model-access-store-rows.ts";

export {
  ProviderCredentialConflictError,
  type DisconnectCredentialStoreResult,
  type ReplaceCredentialSecretStoreInput,
  type SaveCredentialStoreInput,
  type UpdateCredentialCheckStatusStoreInput,
};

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
export interface ModelAccessStore extends CredentialStoreMethods {
  readonly sqlite: SqliteStore;
  readonly environmentId: string;

  /** The Bot model, with `routineCheap` resolved to the Bot model when no Routine model was set. */
  getBotModel(botId: string, executor?: SqliteExecutor): ModelSlotConfig | undefined;
  /** The Routine model the owner set on its own, or `undefined` while Routines follow the Bot model. */
  getRoutineModelOverride(botId: string, executor?: SqliteExecutor): ModelSlotTarget | undefined;
  listBotModels(executor?: SqliteExecutor): ModelSlotConfig[];
  upsertBotModel(input: UpsertBotModelStoreInput, executor?: SqliteExecutor): ModelSlotConfig;
  deleteBotModel(botId: string, executor?: SqliteExecutor): boolean;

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
    ...createCredentialStoreMethods(sqlite, environmentId, masterKey),

    getBotModel(botId, executor) {
      const row = execOf(executor).get("SELECT * FROM model_bot_models WHERE bot_id = ?", botId);
      return row ? mapBotModelRow(row) : undefined;
    },

    getRoutineModelOverride(botId, executor) {
      const row = execOf(executor).get("SELECT * FROM model_bot_models WHERE bot_id = ?", botId);
      return row ? parseBotModelRow(row).routineOverride : undefined;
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
