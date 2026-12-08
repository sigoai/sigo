import {
  runNamespaceMigrations,
  type NamespaceMigrationSet,
  type SqliteRow,
  type SqliteStore,
} from "@sigo/sqlite-store";

import {
  CLOUD_ENVIRONMENTS_NAMESPACE,
  CLOUD_ENVIRONMENTS_TABLE_PREFIX,
  CLOUD_KEEPALIVE_INTERVAL_MS,
  CLOUD_KEEPALIVE_TIMEOUT_MS,
  cloudEnvironmentStateSchema,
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

/** Monthly runtime quota & idempotent settlement port backed by `CloudRuntimeLedger` on D1. */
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

interface StoredStateRow {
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

function readString(row: SqliteRow, key: string): string {
  const value = row[key];
  if (typeof value !== "string") {
    throw new Error(`Expected string column "${key}" in cloud_env_state.`);
  }
  return value;
}

function readNullableString(row: SqliteRow, key: string): string | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new Error(`Expected nullable string column "${key}" in cloud_env_state.`);
  }
  return value;
}

function readNumber(row: SqliteRow, key: string): number {
  const value = row[key];
  if (typeof value !== "number") {
    throw new Error(`Expected number column "${key}" in cloud_env_state.`);
  }
  return value;
}

function readNullableNumber(row: SqliteRow, key: string): number | null {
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

export function directoryBackupKey(environmentId: string, seq: number): string {
  return `backups/${environmentId}/backup-${seq}.bin`;
}

/**
 * Stateful lifecycle controller for a single Cloud environment (`CloudEnvironmentDO`):
 * manages `Running | Hibernated | Waking`, coalesces concurrent boots, survives DO eviction
 * keepalive resets, persists/restores R2 `DirectoryBackup` archives, meters active seconds
 * idempotently, and enforces the 100% quota exhaustion lock.
 */
export class CloudEnvironmentController {
  private readonly environmentId: string;
  private readonly accountId: string;
  private readonly store: SqliteStore;
  private readonly container: ContainerMachinePort;
  private readonly backups: DirectoryBackupPort;
  private readonly ledger: RuntimeMeterPort;
  private readonly alarms: AlarmSchedulerPort;
  private readonly now: () => number;
  private readonly keepaliveIntervalMs: number;
  private readonly keepaliveTimeoutMs: number;
  private readonly onStateChange:
    | ((status: CloudEnvironmentStatus) => Promise<void> | void)
    | undefined;
  private inFlightWake: Promise<CloudWakeResult> | null = null;

  constructor(options: CloudEnvironmentControllerOptions) {
    this.environmentId = options.environmentId;
    this.accountId = options.accountId;
    this.store = options.store;
    this.container = options.container;
    this.backups = options.backups;
    this.ledger = options.ledger;
    this.alarms = options.alarms;
    this.now = options.now ?? (() => Date.now());
    this.keepaliveIntervalMs = options.keepaliveIntervalMs ?? CLOUD_KEEPALIVE_INTERVAL_MS;
    this.keepaliveTimeoutMs = options.keepaliveTimeoutMs ?? CLOUD_KEEPALIVE_TIMEOUT_MS;
    this.onStateChange = options.onStateChange;

    runNamespaceMigrations(this.store, [CLOUD_ENVIRONMENT_DO_MIGRATIONS], {
      allowUnregisteredObjects: this.store.driver === "durable-object",
    });
    this.ensureInitialRow();
  }

  private ensureInitialRow(): void {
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

  private loadState(): StoredStateRow {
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

  private saveState(next: StoredStateRow, event: string): CloudEnvironmentStatus {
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

  private async notifyStateChange(status: CloudEnvironmentStatus): Promise<void> {
    if (this.onStateChange) {
      await this.onStateChange(status);
    }
  }

  status(): CloudEnvironmentStatus {
    return toStatus(this.loadState());
  }

  /**
   * Wakes the Cloud environment container, coalescing concurrent callers onto a single boot.
   * Refuses to boot when monthly cloud quota is 100% exhausted.
   */
  wake(input: { reason?: string } = {}): Promise<CloudWakeResult> {
    if (this.inFlightWake) return this.inFlightWake;
    const promise = this.performWake(input.reason ?? "request").finally(() => {
      this.inFlightWake = null;
    });
    this.inFlightWake = promise;
    return promise;
  }

  private async performWake(reason: string): Promise<CloudWakeResult> {
    const current = this.loadState();
    const now = this.now();

    const quota = await this.ledger.checkQuota(this.accountId, now);
    if (quota.exhausted) {
      const locked = this.saveState(
        {
          ...current,
          state: "hibernated",
          containerInstanceId: null,
          quotaExhausted: true,
          updatedAt: now,
        },
        `wake_blocked_quota:${reason}`,
      );
      await this.alarms.deleteAlarm();
      await this.notifyStateChange(locked);
      return { ok: false, reason: "quota_exhausted", status: locked };
    }

    if (current.state === "running" && current.containerInstanceId) {
      const alive = await this.container.isRunning(current.containerInstanceId);
      if (alive) {
        const refreshed = this.saveState(
          {
            ...current,
            lastHeartbeatAt: now,
            quotaExhausted: false,
            updatedAt: now,
          },
          `wake_already_running:${reason}`,
        );
        await this.alarms.setAlarm(now + this.keepaliveIntervalMs);
        await this.notifyStateChange(refreshed);
        return { ok: true, status: refreshed };
      }
    }

    const waking = this.saveState(
      {
        ...current,
        state: "waking",
        quotaExhausted: false,
        updatedAt: now,
      },
      `wake_start:${reason}`,
    );
    await this.notifyStateChange(waking);

    try {
      const backupPayload = current.activeBackupKey
        ? await this.backups.get(current.activeBackupKey)
        : null;
      const started = await this.container.start({
        environmentId: this.environmentId,
        backupKey: current.activeBackupKey,
        backupPayload,
      });
      const bootedAt = this.now();
      const running = this.saveState(
        {
          ...current,
          state: "running",
          containerInstanceId: started.instanceId,
          startedAt: bootedAt,
          lastHeartbeatAt: bootedAt,
          lastMeteredAt: bootedAt,
          nextWakeAt: null,
          quotaExhausted: false,
          updatedAt: bootedAt,
        },
        `wake_ready:${reason}`,
      );
      await this.alarms.setAlarm(bootedAt + this.keepaliveIntervalMs);
      await this.notifyStateChange(running);
      return { ok: true, status: running };
    } catch (error) {
      const failedAt = this.now();
      const reverted = this.saveState(
        {
          ...current,
          state: "hibernated",
          containerInstanceId: null,
          updatedAt: failedAt,
        },
        `wake_failed:${reason}`,
      );
      await this.notifyStateChange(reverted);
      throw error;
    }
  }

  /**
   * Flushes container state to R2 via `DirectoryBackup`, stops the container, idempotently
   * settles accrued runtime seconds, and arms the DO alarm for `nextWakeAt` if provided.
   */
  async hibernate(
    input: {
      nextWakeAt?: number | null;
      runtimeSecondsDelta?: number;
      settlementId?: string;
      reason?: string;
    } = {},
  ): Promise<CloudEnvironmentStatus> {
    if (this.inFlightWake) {
      try {
        await this.inFlightWake;
      } catch {
        // Ignore failed in-flight wake; hibernate reconciles from persisted state below.
      }
    }
    const current = this.loadState();
    const now = this.now();

    const elapsedSeconds = this.computeElapsedSeconds(current, now, input.runtimeSecondsDelta);
    let quotaExhausted = current.quotaExhausted;
    if (elapsedSeconds > 0) {
      const settlementId =
        input.settlementId ??
        `hib:${this.environmentId}:${current.lastMeteredAt ?? current.startedAt ?? 0}:${now}`;
      const metered = await this.ledger.recordUsage({
        settlementId,
        accountId: this.accountId,
        environmentId: this.environmentId,
        seconds: elapsedSeconds,
        nowMs: now,
      });
      quotaExhausted = metered.exhausted;
    } else {
      const quota = await this.ledger.checkQuota(this.accountId, now);
      quotaExhausted = quota.exhausted;
    }

    let nextBackupKey = current.activeBackupKey;
    let nextBackupSeq = current.backupSeq;
    if (current.containerInstanceId) {
      const alive = await this.container.isRunning(current.containerInstanceId);
      if (alive) {
        const backup = await this.container.createDirectoryBackup(current.containerInstanceId);
        nextBackupSeq = current.backupSeq + 1;
        nextBackupKey = directoryBackupKey(this.environmentId, nextBackupSeq);
        await this.backups.put(nextBackupKey, backup.payload);
        await this.container.stop(current.containerInstanceId);
      }
    }

    const nextWakeAt = input.nextWakeAt === undefined ? current.nextWakeAt : input.nextWakeAt;
    const hibernated = this.saveState(
      {
        ...current,
        state: "hibernated",
        containerInstanceId: null,
        hibernatedAt: now,
        lastMeteredAt: now,
        nextWakeAt,
        activeBackupKey: nextBackupKey,
        backupSeq: nextBackupSeq,
        quotaExhausted,
        updatedAt: now,
      },
      `hibernate:${input.reason ?? "requested"}`,
    );

    if (!quotaExhausted && nextWakeAt !== null) {
      await this.alarms.setAlarm(nextWakeAt);
    } else {
      await this.alarms.deleteAlarm();
    }
    await this.notifyStateChange(hibernated);
    return hibernated;
  }

  /**
   * Records a keepalive heartbeat and meters elapsed runtime seconds idempotently.
   * When usage reaches 100%, immediately flushes R2 backup, stops the container, and locks execution.
   */
  async heartbeat(
    input: {
      runtimeSecondsDelta?: number;
      settlementId?: string;
      nextWakeAt?: number | null;
    } = {},
  ): Promise<CloudHeartbeatResult> {
    const current = this.loadState();
    const now = this.now();
    const elapsedSeconds = this.computeElapsedSeconds(current, now, input.runtimeSecondsDelta);

    let quota: QuotaCheckResult;
    if (elapsedSeconds > 0) {
      const settlementId =
        input.settlementId ??
        `hb:${this.environmentId}:${current.lastMeteredAt ?? current.startedAt ?? 0}:${now}`;
      quota = await this.ledger.recordUsage({
        settlementId,
        accountId: this.accountId,
        environmentId: this.environmentId,
        seconds: elapsedSeconds,
        nowMs: now,
      });
    } else {
      quota = await this.ledger.checkQuota(this.accountId, now);
    }

    if (quota.exhausted) {
      const locked = await this.flushBackupAndLockQuota(current, now, "heartbeat_quota_exhausted");
      return { status: locked, warning80: true, quotaExhausted: true };
    }

    const nextWakeAt = input.nextWakeAt === undefined ? current.nextWakeAt : input.nextWakeAt;
    const updated = this.saveState(
      {
        ...current,
        lastHeartbeatAt: now,
        lastMeteredAt: now,
        nextWakeAt,
        quotaExhausted: false,
        updatedAt: now,
      },
      "heartbeat",
    );
    if (updated.state === "running") {
      await this.alarms.setAlarm(now + this.keepaliveIntervalMs);
    }
    await this.notifyStateChange(updated);
    return { status: updated, warning80: quota.warning80, quotaExhausted: false };
  }

  /**
   * Handles Durable Object alarms:
   * - While `running`: settles runtime, reconciles post-eviction keepalive state, enforces quota lock,
   *   and auto-hibernates after keepalive timeout.
   * - While `hibernated`: triggers scheduled `onWake` wakeup unless quota is exhausted.
   */
  async onAlarm(): Promise<CloudEnvironmentStatus> {
    const current = this.loadState();
    const now = this.now();

    if (current.state === "running" && current.containerInstanceId) {
      const alive = await this.container.isRunning(current.containerInstanceId);
      const elapsedSeconds = this.computeElapsedSeconds(current, now);
      let quota: QuotaCheckResult;
      if (elapsedSeconds > 0) {
        quota = await this.ledger.recordUsage({
          settlementId: `alarm:${this.environmentId}:${current.lastMeteredAt ?? current.startedAt ?? 0}:${now}`,
          accountId: this.accountId,
          environmentId: this.environmentId,
          seconds: elapsedSeconds,
          nowMs: now,
        });
      } else {
        quota = await this.ledger.checkQuota(this.accountId, now);
      }

      if (quota.exhausted) {
        return this.flushBackupAndLockQuota(current, now, "alarm_quota_exhausted");
      }

      if (!alive) {
        const reconciled = this.saveState(
          {
            ...current,
            state: "hibernated",
            containerInstanceId: null,
            hibernatedAt: now,
            lastMeteredAt: now,
            quotaExhausted: false,
            updatedAt: now,
          },
          "alarm_reconciled_stopped",
        );
        if (reconciled.nextWakeAt !== null) {
          await this.alarms.setAlarm(reconciled.nextWakeAt);
        } else {
          await this.alarms.deleteAlarm();
        }
        await this.notifyStateChange(reconciled);
        return reconciled;
      }

      const lastSeen = current.lastHeartbeatAt ?? current.startedAt ?? now;
      if (now - lastSeen >= this.keepaliveTimeoutMs) {
        return this.hibernate({
          nextWakeAt: current.nextWakeAt,
          runtimeSecondsDelta: 0,
          reason: "keepalive_timeout",
        });
      }

      const keptAlive = this.saveState(
        {
          ...current,
          lastMeteredAt: now,
          quotaExhausted: false,
          updatedAt: now,
        },
        "alarm_keepalive",
      );
      await this.alarms.setAlarm(now + this.keepaliveIntervalMs);
      await this.notifyStateChange(keptAlive);
      return keptAlive;
    }

    if (current.state === "waking") {
      // Evicted mid-boot: reconcile cleanly to hibernated so subsequent callers can wake cleanly.
      const reconciled = this.saveState(
        {
          ...current,
          state: "hibernated",
          containerInstanceId: null,
          updatedAt: now,
        },
        "alarm_reconciled_waking",
      );
      await this.notifyStateChange(reconciled);
      return reconciled;
    }

    // Hibernated state: check scheduled `onWake` timestamp.
    if (current.nextWakeAt === null) {
      await this.alarms.deleteAlarm();
      return toStatus(current);
    }
    if (now < current.nextWakeAt) {
      await this.alarms.setAlarm(current.nextWakeAt);
      return toStatus(current);
    }
    const result = await this.wake({ reason: "scheduled_alarm" });
    return result.status;
  }

  private computeElapsedSeconds(
    current: StoredStateRow,
    now: number,
    explicitDelta?: number,
  ): number {
    if (explicitDelta !== undefined) return Math.max(0, Math.floor(explicitDelta));
    if (current.state !== "running") return 0;
    const anchor = current.lastMeteredAt ?? current.startedAt;
    if (anchor === null || now <= anchor) return 0;
    return Math.floor((now - anchor) / 1000);
  }

  private async flushBackupAndLockQuota(
    current: StoredStateRow,
    now: number,
    event: string,
  ): Promise<CloudEnvironmentStatus> {
    let nextBackupKey = current.activeBackupKey;
    let nextBackupSeq = current.backupSeq;
    if (current.containerInstanceId) {
      const alive = await this.container.isRunning(current.containerInstanceId);
      if (alive) {
        const backup = await this.container.createDirectoryBackup(current.containerInstanceId);
        nextBackupSeq = current.backupSeq + 1;
        nextBackupKey = directoryBackupKey(this.environmentId, nextBackupSeq);
        await this.backups.put(nextBackupKey, backup.payload);
        await this.container.stop(current.containerInstanceId);
      }
    }
    const locked = this.saveState(
      {
        ...current,
        state: "hibernated",
        containerInstanceId: null,
        hibernatedAt: now,
        lastMeteredAt: now,
        activeBackupKey: nextBackupKey,
        backupSeq: nextBackupSeq,
        quotaExhausted: true,
        updatedAt: now,
      },
      event,
    );
    await this.alarms.deleteAlarm();
    await this.notifyStateChange(locked);
    return locked;
  }
}
