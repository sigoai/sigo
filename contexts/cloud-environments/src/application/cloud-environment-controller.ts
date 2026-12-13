import { runNamespaceMigrations, type SqliteStore } from "@sigo/sqlite-store";

import {
  CLOUD_KEEPALIVE_INTERVAL_MS,
  CLOUD_KEEPALIVE_TIMEOUT_MS,
  type CloudEnvironmentStatus,
} from "../contract.ts";
import {
  CLOUD_ENVIRONMENT_DO_MIGRATIONS,
  type AlarmSchedulerPort,
  type CloudEnvironmentControllerOptions,
  type CloudHeartbeatResult,
  type CloudWakeResult,
  type ContainerMachinePort,
  type DirectoryBackupPort,
  type QuotaCheckResult,
  type RuntimeMeterPort,
  type StoredStateRow,
} from "./cloud-environment-controller-types.ts";
import { computeElapsedSeconds, flushDirectoryBackup } from "./cloud-environment-runtime.ts";
import { CloudEnvironmentStateStore } from "./cloud-environment-state.ts";

export * from "./cloud-environment-controller-types.ts";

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
  private readonly state: CloudEnvironmentStateStore;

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
    this.state = new CloudEnvironmentStateStore(
      this.store,
      this.environmentId,
      this.accountId,
      this.now,
    );

    runNamespaceMigrations(this.store, [CLOUD_ENVIRONMENT_DO_MIGRATIONS], {
      allowUnregisteredObjects: this.store.driver === "durable-object",
    });
    this.state.ensureInitialRow();
  }

  private async notifyStateChange(status: CloudEnvironmentStatus): Promise<void> {
    if (this.onStateChange) {
      await this.onStateChange(status);
    }
  }
  status(): CloudEnvironmentStatus {
    return this.state.status();
  }

  /**
   * Wakes the Cloud environment container, coalescing concurrent callers onto a single boot.
   * Refuses to boot when daily cloud quota is 100% exhausted.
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
    const current = this.state.load();
    const now = this.now();

    const quota = await this.ledger.checkQuota(this.accountId, now);
    if (quota.exhausted) {
      const locked = this.state.save(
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
        const refreshed = this.state.save(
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

    const waking = this.state.save(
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
      const running = this.state.save(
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
      const reverted = this.state.save(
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
    const current = this.state.load();
    const now = this.now();

    const elapsedSeconds = computeElapsedSeconds(current, now, input.runtimeSecondsDelta);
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

    const { key: nextBackupKey, seq: nextBackupSeq } = await flushDirectoryBackup(
      this.container,
      this.backups,
      this.environmentId,
      current,
    );

    const nextWakeAt = input.nextWakeAt === undefined ? current.nextWakeAt : input.nextWakeAt;
    const hibernated = this.state.save(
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
    const current = this.state.load();
    const now = this.now();
    const elapsedSeconds = computeElapsedSeconds(current, now, input.runtimeSecondsDelta);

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
    const updated = this.state.save(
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
    const current = this.state.load();
    const now = this.now();

    if (current.state === "running" && current.containerInstanceId) {
      const alive = await this.container.isRunning(current.containerInstanceId);
      const elapsedSeconds = computeElapsedSeconds(current, now);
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
        const reconciled = this.state.save(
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

      const keptAlive = this.state.save(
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
      const reconciled = this.state.save(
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
      return this.state.status();
    }
    if (now < current.nextWakeAt) {
      await this.alarms.setAlarm(current.nextWakeAt);
      return this.state.status();
    }
    const result = await this.wake({ reason: "scheduled_alarm" });
    return result.status;
  }

  private async flushBackupAndLockQuota(
    current: StoredStateRow,
    now: number,
    event: string,
  ): Promise<CloudEnvironmentStatus> {
    const { key: nextBackupKey, seq: nextBackupSeq } = await flushDirectoryBackup(
      this.container,
      this.backups,
      this.environmentId,
      current,
    );
    const locked = this.state.save(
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
