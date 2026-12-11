import assert from "node:assert/strict";

import { describe, test } from "vitest";

import {
  formatCloudEnvironmentStatusLabel,
  formatCloudHours,
  formatQuotaResetTime,
  formatRemainingQuota,
  remainingQuotaPercent,
  resolveNewBotRuntimeChoice,
  shouldShowPlanBadge,
} from "./index.ts";

describe("cloud-environments headless helpers", () => {
  test("formats daily cloud usage, status labels, plan badges, and Bot creation runtime defaults", () => {
    assert.equal(formatCloudHours(1440), "0.4 hours");
    assert.equal(formatCloudHours(3600), "1 hour");
    assert.equal(formatCloudHours(14_400), "4 hours");
    assert.equal(formatRemainingQuota(48 * 60), "48 min left");
    assert.equal(formatRemainingQuota(3 * 3600 + 12 * 60), "3 h 12 min left");
    assert.equal(formatCloudEnvironmentStatusLabel("running", false), "Running");
    assert.equal(formatCloudEnvironmentStatusLabel("hibernated", false), "Hibernated");
    assert.equal(formatCloudEnvironmentStatusLabel("waking", false), "Waking up");
    assert.equal(formatCloudEnvironmentStatusLabel("hibernated", true), "Paused");
    assert.match(formatQuotaResetTime("2026-12-12T00:00:00.000Z"), /^\d{1,2}:\d{2}$/);
    assert.equal(formatQuotaResetTime("invalid"), "tomorrow");

    const usageFree = {
      accountId: "acc_1",
      day: "2026-12-11",
      plan: "free" as const,
      limitSeconds: 0,
      usedSeconds: 0,
      remainingSeconds: 0,
      usageRatio: 1,
      warning80: false,
      exhausted: true,
      resetsAt: "2026-12-12T00:00:00.000Z",
      environments: [],
    };
    const usagePro = {
      accountId: "acc_1",
      day: "2026-12-11",
      plan: "pro" as const,
      limitSeconds: 3600,
      usedSeconds: 2880,
      remainingSeconds: 720,
      usageRatio: 0.8,
      warning80: true,
      exhausted: false,
      resetsAt: "2026-12-12T00:00:00.000Z",
      environments: [],
    };
    const usageMax = {
      ...usagePro,
      plan: "max" as const,
      limitSeconds: 14_400,
      usedSeconds: 2880,
      remainingSeconds: 11_520,
      usageRatio: 0.2,
      warning80: false,
    };

    assert.equal(remainingQuotaPercent(usageFree), 0);
    assert.equal(remainingQuotaPercent(usagePro), 20);
    assert.equal(shouldShowPlanBadge({ signedIn: false, cloudUsage: usagePro }), undefined);
    assert.equal(shouldShowPlanBadge({ signedIn: true, cloudUsage: usageFree }), undefined);
    assert.equal(shouldShowPlanBadge({ signedIn: true, cloudUsage: usagePro }), "Pro");
    assert.equal(shouldShowPlanBadge({ signedIn: true, cloudUsage: usageMax }), "Max");

    const freeChoice = resolveNewBotRuntimeChoice({
      hasOnlineLocal: false,
      cloudUsage: usageFree,
    });
    assert.equal(freeChoice.cloudLocked, true);
    assert.equal(freeChoice.defaultRuntime, "local");
    assert.equal(freeChoice.cloudNote, "Not on Free");

    assert.equal(
      resolveNewBotRuntimeChoice({ hasOnlineLocal: true, cloudUsage: usagePro }).defaultRuntime,
      "local",
    );
    const proOfflineChoice = resolveNewBotRuntimeChoice({
      hasOnlineLocal: false,
      cloudUsage: usagePro,
    });
    assert.equal(proOfflineChoice.defaultRuntime, "cloud");
    assert.equal(proOfflineChoice.cloudLocked, false);
    assert.equal(proOfflineChoice.cloudNote, "Pro · 12 min left today");

    const maxOfflineChoice = resolveNewBotRuntimeChoice({
      hasOnlineLocal: false,
      cloudUsage: usageMax,
    });
    assert.equal(maxOfflineChoice.defaultRuntime, "cloud");
    assert.equal(maxOfflineChoice.cloudNote, "Max · 3 h 12 min left today");

    const exhaustedChoice = resolveNewBotRuntimeChoice({
      hasOnlineLocal: false,
      cloudUsage: { ...usagePro, usedSeconds: 3600, remainingSeconds: 0, exhausted: true },
    });
    assert.equal(exhaustedChoice.cloudLocked, true);
    assert.equal(exhaustedChoice.defaultRuntime, "local");
    assert.equal(exhaustedChoice.cloudNote, "Today's cloud time used up");
  });
});
