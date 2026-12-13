import type { SqliteStore } from "@sigo/sqlite-store";

import { cloudEnvironmentStateSchema, type CloudEnvironmentStatus } from "../contract.ts";
import type { StoredStateRow } from "./cloud-environment-controller-types.ts";

function readString(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== "string") {
    throw new Error(`Expected string column "${key}" in cloud_env_state.`);
  }
  return value;
}

function readNullableString(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new Error(`Expected nullable string column "${key}" in cloud_env_state.`);
  }
  return value;
}

function readNumber(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  if (typeof value !== "number") {
    throw new Error(`Expected number column "${key}" in cloud_env_state.`);
  }
  return value;
}

function readNullableNumber(row: Record<string, unknown>, key: string): number | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "number") {
    throw new Error(`Expected nullable number column "${key}" in cloud_env_state.`);
  }
  return value;
}

function toStatus(row: StoredStateRow): CloudEnvironmentStatus {
  return {
    environmentId: row.environmentId,
    accountId: row.accountId,
    state: row.state,
    containerInstanceId: row.containerInstanceId,
    startedAt: row.startedAt,
    hibernatedAt: row.hibernatedAt,
    lastHeartbeatAt: row.lastHeartbeatAt,
    nextWakeAt: row.nextWakeAt,
    activeBackupKey: row.activeBackupKey,
    quotaExhausted: row.quotaExhausted,
  };
}

/** Reads and writes the single `cloud_env_state` row plus its transition log. */
export class CloudEnvironmentStateStore {
  private readonly store: SqliteStore;
  private readonly environmentId: string;
  private readonly accountId: string;
  private readonly now: () => number;

  constructor(store: SqliteStore, environmentId: string, accountId: string, now: () => number) {
    this.store = store;
    this.environmentId = environmentId;
    this.accountId = accountId;
    this.now = now;
  }

  ensureInitialRow(): void {
    const existing = this.store.get("SELECT id FROM cloud_env_state WHERE id = 1");
    if (existing) return;
    const now = this.now();
    this.store.run(
      `INSERT INTO cloud_env_state (
        id, environment_id, account_id, state, container_instance_id,
        started_at, hibernated_at, last_heartbeat_at, last_metered_at,
        next_wake_at, active_backup_key, backup_seq, quota_exhausted, updated_at
      ) VALUES (1, ?, ?, 'hibernated', NULL, NULL, ?, NULL, NULL, NULL, NULL, 0, 0, ?)`,
      this.environmentId,
      this.accountId,
      now,
      now,
    );
  }

  load(): StoredStateRow {
    const row = this.store.get("SELECT * FROM cloud_env_state WHERE id = 1");
    if (!row) {
      throw new Error("cloud_env_state singleton row is missing.");
    }
    return {
      environmentId: readString(row, "environment_id"),
      accountId: readString(row, "account_id"),
      state: cloudEnvironmentStateSchema.parse(readString(row, "state")),
      containerInstanceId: readNullableString(row, "container_instance_id"),
      startedAt: readNullableNumber(row, "started_at"),
      hibernatedAt: readNullableNumber(row, "hibernated_at"),
      lastHeartbeatAt: readNullableNumber(row, "last_heartbeat_at"),
      lastMeteredAt: readNullableNumber(row, "last_metered_at"),
      nextWakeAt: readNullableNumber(row, "next_wake_at"),
      activeBackupKey: readNullableString(row, "active_backup_key"),
      backupSeq: readNumber(row, "backup_seq"),
      quotaExhausted: readNumber(row, "quota_exhausted") !== 0,
      updatedAt: readNumber(row, "updated_at"),
    };
  }

  save(next: StoredStateRow, event: string): CloudEnvironmentStatus {
    this.store.transaction((tx) => {
      tx.run(
        `UPDATE cloud_env_state SET
          state = ?,
          container_instance_id = ?,
          started_at = ?,
          hibernated_at = ?,
          last_heartbeat_at = ?,
          last_metered_at = ?,
          next_wake_at = ?,
          active_backup_key = ?,
          backup_seq = ?,
          quota_exhausted = ?,
          updated_at = ?
        WHERE id = 1`,
        next.state,
        next.containerInstanceId,
        next.startedAt,
        next.hibernatedAt,
        next.lastHeartbeatAt,
        next.lastMeteredAt,
        next.nextWakeAt,
        next.activeBackupKey,
        next.backupSeq,
        next.quotaExhausted ? 1 : 0,
        next.updatedAt,
      );
      tx.run(
        "INSERT INTO cloud_env_transitions (event, state, recorded_at) VALUES (?, ?, ?)",
        event,
        next.state,
        next.updatedAt,
      );
    });
    return toStatus(next);
  }

  status(): CloudEnvironmentStatus {
    return toStatus(this.load());
  }
}
