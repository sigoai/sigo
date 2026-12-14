import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import { routineTriggerSchema } from "../contract.ts";
import type {
  ConditionStateSnapshot,
  RoutineModelSlot,
  RoutineTrigger,
  RoutineSummary,
} from "../contract.ts";
import { createUninitializedConditionState } from "../domain/condition.ts";
import {
  mapConditionRow,
  routineRowSchema,
  type InsertRoutineRow,
} from "./routine-store-records.ts";

export interface RoutineRowMethods {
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

  resetAllConditionBaselines(now: number, executor?: SqliteExecutor): number;

  getConditionState(routineId: string, executor?: SqliteExecutor): ConditionStateSnapshot;

  saveConditionState(
    routineId: string,
    state: ConditionStateSnapshot,
    now: number,
    executor?: SqliteExecutor,
  ): void;
}
export function createRoutineRowMethods(sqlite: SqliteStore): RoutineRowMethods {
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

  return {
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
    resetAllConditionBaselines,
    getConditionState,
    saveConditionState,
  };
}
