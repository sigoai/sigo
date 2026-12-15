import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import type { SyncStoreTables } from "./schema.ts";

export interface SyncAlarmScheduler {
  setAlarm(atMs: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}

export interface SyncAlarm {
  readonly owner: string;
  readonly scheduledAt: number;
}

const RETENTION_ALARM_OWNER = "kernel:retention_cleanup";
const minCreatedAtRowSchema = z.object({ min_created_at: z.number().int().nullable() });
const alarmRowSchema = z.object({ owner: z.string(), scheduled_at: z.number().int() });

export function readDueAlarms(store: SqliteExecutor, table: string, now: number): SyncAlarm[] {
  return store
    .all(`SELECT owner, scheduled_at FROM ${table} WHERE scheduled_at <= ?`, now)
    .map((raw) => {
      const row = alarmRowSchema.parse(raw);
      return { owner: row.owner, scheduledAt: row.scheduled_at };
    });
}

export function setAlarm(
  tx: SqliteExecutor,
  table: string,
  owner: string,
  scheduledAt: number,
): void {
  tx.run(
    `INSERT INTO ${table} (owner, scheduled_at) VALUES (?, ?)
     ON CONFLICT(owner) DO UPDATE SET scheduled_at = excluded.scheduled_at`,
    owner,
    scheduledAt,
  );
}

export function deleteAlarm(tx: SqliteExecutor, table: string, owner: string): void {
  tx.run(`DELETE FROM ${table} WHERE owner = ?`, owner);
}

export async function syncAlarm(
  store: SqliteExecutor,
  table: string,
  scheduler: SyncAlarmScheduler,
): Promise<void> {
  const raw = store.get(
    `SELECT owner, scheduled_at FROM ${table} ORDER BY scheduled_at ASC LIMIT 1`,
  );
  if (raw) {
    await scheduler.setAlarm(alarmRowSchema.parse(raw).scheduled_at);
  } else {
    await scheduler.deleteAlarm();
  }
}

export function scheduleRetention(
  tx: SqliteExecutor,
  tables: SyncStoreTables,
  changeLogRetentionMs: number,
  mutationRetentionMs: number,
): void {
  const oldestChangeRow = tx.get(`SELECT MIN(created_at) AS min_created_at FROM ${tables.changes}`);
  const oldestMutationRow = tx.get(
    `SELECT MIN(created_at) AS min_created_at FROM ${tables.mutations}`,
  );
  const oldestChange = oldestChangeRow
    ? minCreatedAtRowSchema.parse(oldestChangeRow).min_created_at
    : null;
  const oldestMutation = oldestMutationRow
    ? minCreatedAtRowSchema.parse(oldestMutationRow).min_created_at
    : null;

  const nextExpiry = Math.min(
    oldestChange === null ? Infinity : oldestChange + changeLogRetentionMs,
    oldestMutation === null ? Infinity : oldestMutation + mutationRetentionMs,
  );

  if (nextExpiry === Infinity) {
    deleteAlarm(tx, tables.alarms, RETENTION_ALARM_OWNER);
  } else {
    setAlarm(tx, tables.alarms, RETENTION_ALARM_OWNER, nextExpiry);
  }
}

export function pruneRetention(
  tx: SqliteExecutor,
  tables: SyncStoreTables,
  now: number,
  changeLogRetentionMs: number,
  mutationRetentionMs: number,
): void {
  tx.run(`DELETE FROM ${tables.changes} WHERE created_at <= ?`, now - changeLogRetentionMs);
  tx.run(`DELETE FROM ${tables.mutations} WHERE created_at <= ?`, now - mutationRetentionMs);
  scheduleRetention(tx, tables, changeLogRetentionMs, mutationRetentionMs);
}
