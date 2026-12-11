import assert from "node:assert/strict";

import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { describe, test } from "vitest";

import {
  CloudEnvironmentController,
  type AlarmSchedulerPort,
  type ContainerMachinePort,
  type DirectoryBackupPort,
  type RuntimeMeterPort,
} from "./application/cloud-environment-controller.ts";
import { currentDayKey, nextDayResetIso } from "./infrastructure/cloud-runtime-ledger.ts";

function createTestHarness(initialLimitSeconds = 1_000, initialNow = 1_765_000_000_000) {
  let now = initialNow;
  const usedByDay = new Map<string, number>();
  const settledIds = new Set<string>();
  const getUsedForDay = (ms: number) => usedByDay.get(currentDayKey(ms)) ?? 0;
  const backups = new Map<string, Uint8Array>();
  let startCount = 0;
  let stopCount = 0;
  let restoreCount = 0;
  let backupCount = 0;
  let nextInstance = 1;
  const runningInstances = new Set<string>();
  let scheduledAlarmAt: number | null = null;
  let startGate: Promise<void> | null = null;
  let releaseStart: (() => void) | null = null;
  let notifyStartEntered: (() => void) | null = null;
  let startEntered: Promise<void> | null = null;

  const store = openNodeSqliteStore(":memory:");

  const container: ContainerMachinePort = {
    async start(input) {
      startCount += 1;
      notifyStartEntered?.();
      if (startGate) await startGate;
      const instanceId = `ctr-${nextInstance++}`;
      runningInstances.add(instanceId);
      if (input.backupPayload) {
        restoreCount += 1;
      }
      return { instanceId };
    },
    async stop(instanceId) {
      stopCount += 1;
      runningInstances.delete(instanceId);
    },
    async isRunning(instanceId) {
      return runningInstances.has(instanceId);
    },
    async createDirectoryBackup(instanceId) {
      backupCount += 1;
      return {
        payload: new TextEncoder().encode(`backup-of-${instanceId}-at-${now}`),
      };
    },
    async restoreDirectoryBackup(_instanceId, _payload) {
      restoreCount += 1;
    },
  };

  const backupStore: DirectoryBackupPort = {
    async put(key, payload) {
      backups.set(key, new Uint8Array(payload));
    },
    async get(key) {
      const value = backups.get(key);
      return value ? new Uint8Array(value) : null;
    },
  };

  const ledger: RuntimeMeterPort = {
    async checkQuota(_accountId, nowMs) {
      const used = getUsedForDay(nowMs);
      const exhausted = initialLimitSeconds <= 0 || used >= initialLimitSeconds;
      return {
        exhausted,
        warning80: initialLimitSeconds > 0 && used / initialLimitSeconds >= 0.8,
        remainingSeconds: Math.max(0, initialLimitSeconds - used),
      };
    },
    async recordUsage(input) {
      const dayKey = currentDayKey(input.nowMs);
      const applied = !settledIds.has(input.settlementId);
      if (applied) {
        settledIds.add(input.settlementId);
        usedByDay.set(dayKey, (usedByDay.get(dayKey) ?? 0) + input.seconds);
      }
      const used = getUsedForDay(input.nowMs);
      const exhausted = initialLimitSeconds <= 0 || used >= initialLimitSeconds;
      return {
        applied,
        exhausted,
        warning80: initialLimitSeconds > 0 && used / initialLimitSeconds >= 0.8,
        remainingSeconds: Math.max(0, initialLimitSeconds - used),
      };
    },
  };

  const alarms: AlarmSchedulerPort = {
    async setAlarm(atMs) {
      scheduledAlarmAt = atMs;
    },
    async deleteAlarm() {
      scheduledAlarmAt = null;
    },
    async getAlarm() {
      return scheduledAlarmAt;
    },
  };

  const createController = () =>
    new CloudEnvironmentController({
      environmentId: "11111111-1111-4111-8111-111111111111",
      accountId: "acc-1",
      store,
      container,
      backups: backupStore,
      ledger,
      alarms,
      now: () => now,
    });

  return {
    createController,
    advance(ms: number) {
      now += ms;
    },
    setNow(ms: number) {
      now = ms;
    },
    pauseNextStart() {
      startEntered = new Promise<void>((resolve) => {
        notifyStartEntered = resolve;
      });
      startGate = new Promise<void>((resolve) => {
        releaseStart = resolve;
      });
    },
    async waitForStartEntered() {
      if (startEntered) await startEntered;
    },
    resumeStart() {
      releaseStart?.();
      startGate = null;
      releaseStart = null;
      startEntered = null;
      notifyStartEntered = null;
    },
    getStats() {
      return {
        startCount,
        stopCount,
        restoreCount,
        backupCount,
        usedSeconds: getUsedForDay(now),
        scheduledAlarmAt,
        backupsSize: backups.size,
        runningInstances: [...runningInstances],
      };
    },
    stopContainerExternally(instanceId: string) {
      runningInstances.delete(instanceId);
    },
    dispose() {
      store.close();
    },
  };
}

describe("CloudEnvironmentController lifecycle", () => {
  test("coalesces concurrent wake calls and transitions hibernated -> waking -> running", async () => {
    const harness = createTestHarness();
    try {
      const controller = harness.createController();
      assert.equal(controller.status().state, "hibernated");

      harness.pauseNextStart();
      const firstWake = controller.wake({ reason: "browser" });
      const secondWake = controller.wake({ reason: "webhook" });

      await harness.waitForStartEntered();
      assert.equal(controller.status().state, "waking");
      harness.resumeStart();

      const [r1, r2] = await Promise.all([firstWake, secondWake]);
      assert.equal(r1.ok, true);
      assert.equal(r2.ok, true);
      assert.equal(r1.status.state, "running");
      assert.equal(r1.status.containerInstanceId, r2.status.containerInstanceId);
      assert.equal(harness.getStats().startCount, 1);
    } finally {
      harness.dispose();
    }
  });

  test("backs up state to R2 on hibernate, arms onWake alarm, and restores on scheduled wake", async () => {
    const harness = createTestHarness();
    try {
      const controller = harness.createController();
      const woken = await controller.wake({ reason: "user" });
      assert.equal(woken.ok, true);

      harness.advance(25_000);
      const wakeAt = 1_765_000_000_000 + 120_000;
      const hibernated = await controller.hibernate({
        nextWakeAt: wakeAt,
        settlementId: "settle-hib-1",
      });
      assert.equal(hibernated.state, "hibernated");
      assert.ok(hibernated.activeBackupKey);
      assert.equal(hibernated.nextWakeAt, wakeAt);
      assert.equal(harness.getStats().backupCount, 1);
      assert.equal(harness.getStats().stopCount, 1);
      assert.equal(harness.getStats().usedSeconds, 25);
      assert.equal(harness.getStats().scheduledAlarmAt, wakeAt);

      // Re-calling alarm before wakeAt does not wake prematurely.
      harness.setNow(wakeAt - 5_000);
      await controller.onAlarm();
      assert.equal(controller.status().state, "hibernated");
      assert.equal(harness.getStats().startCount, 1);

      // At wakeAt, alarm wakes container and restores persisted R2 DirectoryBackup.
      harness.setNow(wakeAt);
      await controller.onAlarm();
      assert.equal(controller.status().state, "running");
      assert.equal(harness.getStats().startCount, 2);
      assert.equal(harness.getStats().restoreCount, 1);
    } finally {
      harness.dispose();
    }
  });

  test("survives DO eviction keepalive resets without double-starting a running container", async () => {
    const harness = createTestHarness();
    try {
      const firstInstance = harness.createController();
      const woken = await firstInstance.wake({ reason: "user" });
      assert.equal(woken.ok, true);
      const containerId = woken.status.containerInstanceId!;

      // Simulate DO eviction and fresh instantiation over the same SQLite store.
      harness.advance(10_000);
      const evictedInstance = harness.createController();
      assert.equal(evictedInstance.status().state, "running");
      assert.equal(evictedInstance.status().containerInstanceId, containerId);

      // Keepalive alarm fires after eviction while container is still alive: meters elapsed seconds and stays running.
      await evictedInstance.onAlarm();
      assert.equal(evictedInstance.status().state, "running");
      assert.equal(harness.getStats().startCount, 1);
      assert.equal(harness.getStats().usedSeconds, 10);

      // If container crashed/disappeared while evicted, reconciliation transitions cleanly to hibernated.
      harness.stopContainerExternally(containerId);
      harness.advance(15_000);
      const thirdInstance = harness.createController();
      await thirdInstance.onAlarm();
      assert.equal(thirdInstance.status().state, "hibernated");
      assert.equal(thirdInstance.status().containerInstanceId, null);
    } finally {
      harness.dispose();
    }
  });

  test("enforces 100% quota exhaustion: flushes backup, stops container, and refuses subsequent wakes", async () => {
    const harness = createTestHarness(60);
    try {
      const controller = harness.createController();
      const woken = await controller.wake({ reason: "user" });
      assert.equal(woken.ok, true);

      // Heartbeat reports 50s -> crosses 80% warning but still running.
      harness.advance(50_000);
      const hb1 = await controller.heartbeat({ settlementId: "hb-1" });
      assert.equal(hb1.status.state, "running");
      assert.equal(hb1.warning80, true);
      assert.equal(hb1.quotaExhausted, false);

      // Repeating same settlementId is idempotent and does not double-meter.
      const hb1Dup = await controller.heartbeat({ settlementId: "hb-1", runtimeSecondsDelta: 50 });
      assert.equal(hb1Dup.quotaExhausted, false);
      assert.equal(harness.getStats().usedSeconds, 50);

      // Advance 15s -> crosses 60s limit -> immediately backs up, stops container, locks quota.
      harness.advance(15_000);
      const hb2 = await controller.heartbeat({ settlementId: "hb-2" });
      assert.equal(hb2.quotaExhausted, true);
      assert.equal(hb2.status.state, "hibernated");
      assert.equal(hb2.status.quotaExhausted, true);
      assert.ok(hb2.status.activeBackupKey);
      assert.equal(harness.getStats().backupCount, 1);
      assert.equal(harness.getStats().stopCount, 1);

      // Subsequent wake attempts fail closed with quota_exhausted without starting container.
      const blocked = await controller.wake({ reason: "webhook" });
      assert.equal(blocked.ok, false);
      assert.equal(blocked.reason, "quota_exhausted");
      assert.equal(harness.getStats().startCount, 1);

      // Crossing UTC midnight resets the daily bucket so the environment unlocks and wakes again.
      const nextDayMs = Date.parse(nextDayResetIso(1_765_000_000_000)) + 1_000;
      harness.setNow(nextDayMs);
      const wokenNextDay = await controller.wake({ reason: "daily_reset" });
      assert.equal(wokenNextDay.ok, true);
      assert.equal(wokenNextDay.status.state, "running");
      assert.equal(wokenNextDay.status.quotaExhausted, false);
      assert.equal(harness.getStats().startCount, 2);
    } finally {
      harness.dispose();
    }
  });

  test("blocks wake immediately for Free accounts (0s daily limit) and formats UTC day keys and reset boundaries", async () => {
    assert.equal(currentDayKey(Date.UTC(2026, 11, 11, 23, 59, 59)), "2026-12-11");
    assert.equal(nextDayResetIso(Date.UTC(2026, 11, 11, 23, 59, 59)), "2026-12-12T00:00:00.000Z");
    assert.equal(currentDayKey(Date.UTC(2026, 11, 31, 12, 0, 0)), "2026-12-31");
    assert.equal(nextDayResetIso(Date.UTC(2026, 11, 31, 12, 0, 0)), "2027-01-01T00:00:00.000Z");

    const harness = createTestHarness(0);
    try {
      const controller = harness.createController();
      const result = await controller.wake({ reason: "browser" });
      assert.equal(result.ok, false);
      assert.equal(result.reason, "quota_exhausted");
      assert.equal(result.status.quotaExhausted, true);
      assert.equal(harness.getStats().startCount, 0);
    } finally {
      harness.dispose();
    }
  });
});
