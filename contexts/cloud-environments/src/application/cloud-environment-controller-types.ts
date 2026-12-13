import type { NamespaceMigrationSet, SqliteStore } from "@sigo/sqlite-store";

import {
  CLOUD_ENVIRONMENTS_NAMESPACE,
  CLOUD_ENVIRONMENTS_TABLE_PREFIX,
  type CloudEnvironmentState,
  type CloudEnvironmentStatus,
} from "../contract.ts";

export interface ContainerStartInput {
  environmentId: string;
  backupKey: string | null;
  backupPayload: Uint8Array | null;
}

export interface ContainerStartResult {
  instanceId: string;
}

export interface ContainerBackupResult {
  payload: Uint8Array;
}

/** Narrow container runtime seam wrapped around Cloudflare `ctx.container` in production and injectable in tests. */
export interface ContainerMachinePort {
  start(input: ContainerStartInput): Promise<ContainerStartResult>;
  stop(instanceId: string): Promise<void>;
  isRunning(instanceId: string): Promise<boolean>;
  createDirectoryBackup(instanceId: string): Promise<ContainerBackupResult>;
  restoreDirectoryBackup(instanceId: string, payload: Uint8Array): Promise<void>;
}

/** R2 persistence port for `DirectoryBackup` archives. */
export interface DirectoryBackupPort {
  put(key: string, payload: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
}

export interface QuotaCheckResult {
  exhausted: boolean;
  warning80: boolean;
  remainingSeconds: number;
}

export interface RuntimeUsageRecordResult extends QuotaCheckResult {
  applied: boolean;
}

/** Daily runtime quota & idempotent settlement port backed by `CloudRuntimeLedger` on D1. */
export interface RuntimeMeterPort {
  checkQuota(accountId: string, nowMs: number): Promise<QuotaCheckResult>;
  recordUsage(input: {
    settlementId: string;
    accountId: string;
    environmentId: string;
    seconds: number;
    nowMs: number;
  }): Promise<RuntimeUsageRecordResult>;
}

/** Durable Object alarm scheduler seam. */
export interface AlarmSchedulerPort {
  setAlarm(scheduledTimeMs: number): Promise<void>;
  deleteAlarm(): Promise<void>;
  getAlarm(): Promise<number | null>;
}

export interface CloudEnvironmentControllerOptions {
  environmentId: string;
  accountId: string;
  store: SqliteStore;
  container: ContainerMachinePort;
  backups: DirectoryBackupPort;
  ledger: RuntimeMeterPort;
  alarms: AlarmSchedulerPort;
  now?: () => number;
  keepaliveIntervalMs?: number;
  keepaliveTimeoutMs?: number;
  onStateChange?: (status: CloudEnvironmentStatus) => Promise<void> | void;
}

export type CloudWakeResult =
  | { ok: true; status: CloudEnvironmentStatus }
  | { ok: false; reason: "quota_exhausted"; status: CloudEnvironmentStatus };

export interface CloudHeartbeatResult {
  status: CloudEnvironmentStatus;
  warning80: boolean;
  quotaExhausted: boolean;
}

export interface StoredStateRow {
  environmentId: string;
  accountId: string;
  state: CloudEnvironmentState;
  containerInstanceId: string | null;
  startedAt: number | null;
  hibernatedAt: number | null;
  lastHeartbeatAt: number | null;
  lastMeteredAt: number | null;
  nextWakeAt: number | null;
  activeBackupKey: string | null;
  backupSeq: number;
  quotaExhausted: boolean;
  updatedAt: number;
}

export const CLOUD_ENVIRONMENT_DO_MIGRATIONS: NamespaceMigrationSet = {
  namespace: CLOUD_ENVIRONMENTS_NAMESPACE,
  prefix: CLOUD_ENVIRONMENTS_TABLE_PREFIX,
  migrations: [
    {
      version: 1,
      name: "cloud_env_state_and_transitions",
      sql: `
        CREATE TABLE cloud_env_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          environment_id TEXT NOT NULL,
          account_id TEXT NOT NULL,
          state TEXT NOT NULL,
          container_instance_id TEXT,
          started_at INTEGER,
          hibernated_at INTEGER,
          last_heartbeat_at INTEGER,
          last_metered_at INTEGER,
          next_wake_at INTEGER,
          active_backup_key TEXT,
          backup_seq INTEGER NOT NULL DEFAULT 0,
          quota_exhausted INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE cloud_env_transitions (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          event TEXT NOT NULL,
          state TEXT NOT NULL,
          recorded_at INTEGER NOT NULL
        );
      `,
    },
  ],
};

export function directoryBackupKey(environmentId: string, seq: number): string {
  return `backups/${environmentId}/backup-${seq}.bin`;
}
