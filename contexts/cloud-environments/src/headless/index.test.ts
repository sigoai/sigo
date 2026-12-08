import assert from "node:assert/strict";

import { describe, test } from "vitest";

import {
  formatCloudEnvironmentStatusLabel,
  formatCloudHours,
  formatRemainingQuota,
  remainingQuotaPercent,
  resolveNewBotRuntimeChoice,
  shouldShowPlanBadge,
} from "./index.ts";

describe("cloud-environments headless helpers", () => {
  test("formats cloud usage, status labels, plan badge visibility, and Bot creation runtime defaults", () => {
    assert.equal(formatCloudHours(2880), "0.8 hours");
    assert.equal(formatCloudHours(162 * 3600), "162 hours");
    assert.equal(formatRemainingQuota(4 * 3600 + 12 * 60), "4 h 12 min left");
    assert.equal(formatCloudEnvironmentStatusLabel("running", false), "Running");
    assert.equal(formatCloudEnvironmentStatusLabel("hibernated", false), "Hibernated");
    assert.equal(formatCloudEnvironmentStatusLabel("waking", false), "Waking up");
    assert.equal(formatCloudEnvironmentStatusLabel("hibernated", true), "Paused");

    const usageTrial = {
      accountId: "acc_1",
      month: "2026-12",
      plan: "trial" as const,
      limitSeconds: 5 * 3600,
      usedSeconds: 4 * 3600,
      remainingSeconds: 3600,
      usageRatio: 0.8,
      warning80: true,
      exhausted: false,
      trialEnded: false,
      resetsAt: "2027-01-01T00:00:00.000Z",
      environments: [],
    };
    assert.equal(remainingQuotaPercent(usageTrial), 20);
    assert.equal(shouldShowPlanBadge({ signedIn: false, cloudUsage: usageTrial }), undefined);
    assert.equal(shouldShowPlanBadge({ signedIn: true, cloudUsage: usageTrial }), undefined);
    assert.equal(
      shouldShowPlanBadge({ signedIn: true, cloudUsage: { ...usageTrial, plan: "pro" } }),
      "Pro",
    );
    assert.equal(
      resolveNewBotRuntimeChoice({ hasOnlineLocal: true, cloudUsage: usageTrial }).defaultRuntime,
      "local",
    );
    assert.equal(
      resolveNewBotRuntimeChoice({ hasOnlineLocal: false, cloudUsage: usageTrial }).defaultRuntime,
      "cloud",
    );
    const exhaustedChoice = resolveNewBotRuntimeChoice({
      hasOnlineLocal: false,
      cloudUsage: { ...usageTrial, usedSeconds: 5 * 3600, remainingSeconds: 0, exhausted: true },
    });
    assert.equal(exhaustedChoice.cloudLocked, true);
    assert.equal(exhaustedChoice.defaultRuntime, "local");
  });
});
