import { randomUUID } from "node:crypto";

import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import type { CoalescedQuotaEvent, QuotaWindowState } from "../contract.ts";
import {
  mapQuotaQueueRow,
  mapQuotaWindowRow,
  type EnqueueQuotaEventStoreInput,
  type UpsertQuotaWindowStoreInput,
} from "./model-access-store-helpers.ts";

export interface QuotaMethods {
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
}

export function createQuotaMethods(sqlite: SqliteStore, environmentId: string): QuotaMethods {
  function execOf(executor?: SqliteExecutor): SqliteExecutor {
    return executor ?? sqlite;
  }

  return {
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
  };
}
