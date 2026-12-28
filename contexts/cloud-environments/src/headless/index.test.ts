import assert from "node:assert/strict";

import { describe, test } from "vitest";

import {
  formatCloudEnvironmentStatusLabel,
  formatCloudHours,
  formatQuotaResetTime,
  formatRemainingQuota,
  newBotMeans,
  remainingQuotaPercent,
  resolveNewBotCreateDisabledReason,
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
    assert.equal(freeChoice.cloud.locked, true);
    assert.equal(freeChoice.defaultRuntime, "local");
    assert.equal(freeChoice.cloud.note, "Not on Free");

    assert.equal(
      resolveNewBotRuntimeChoice({ hasOnlineLocal: true, cloudUsage: usagePro }).defaultRuntime,
      "local",
    );
    const proOfflineChoice = resolveNewBotRuntimeChoice({
      hasOnlineLocal: false,
      cloudUsage: usagePro,
    });
    assert.equal(proOfflineChoice.defaultRuntime, "cloud");
    assert.equal(proOfflineChoice.cloud.locked, false);
    assert.equal(proOfflineChoice.cloud.note, "Pro · 12 min left today");

    const maxOfflineChoice = resolveNewBotRuntimeChoice({
      hasOnlineLocal: false,
      cloudUsage: usageMax,
    });
    assert.equal(maxOfflineChoice.defaultRuntime, "cloud");
    assert.equal(maxOfflineChoice.cloud.note, "Max · 3 h 12 min left today");

    const exhaustedChoice = resolveNewBotRuntimeChoice({
      hasOnlineLocal: false,
      cloudUsage: { ...usagePro, usedSeconds: 3600, remainingSeconds: 0, exhausted: true },
    });
    assert.equal(exhaustedChoice.cloud.locked, true);
    assert.equal(exhaustedChoice.defaultRuntime, "local");
    assert.equal(exhaustedChoice.cloud.note, "Today's cloud time used up");
  });

  test("derives complete Local and Cloud computer card models across the full runtime matrix", () => {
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
      usedSeconds: 720,
      remainingSeconds: 2880,
      usageRatio: 0.2,
      warning80: false,
      exhausted: false,
      resetsAt: "2026-12-12T00:00:00.000Z",
      environments: [],
    };
    const usageMax = {
      accountId: "acc_1",
      day: "2026-12-11",
      plan: "max" as const,
      limitSeconds: 14_400,
      usedSeconds: 2880,
      remainingSeconds: 11_520,
      usageRatio: 0.2,
      warning80: false,
      exhausted: false,
      resetsAt: "2026-12-12T00:00:00.000Z",
      environments: [],
    };
    const usageProExhausted = {
      ...usagePro,
      usedSeconds: 3600,
      remainingSeconds: 0,
      usageRatio: 1,
      warning80: true,
      exhausted: true,
    };
    const usageMaxExhausted = {
      ...usageMax,
      usedSeconds: 14_400,
      remainingSeconds: 0,
      usageRatio: 1,
      warning80: true,
      exhausted: true,
    };

    // 1. Local online + Pro available + agent detected (DeskBotNew env=local)
    const localOnlinePro = resolveNewBotRuntimeChoice({
      hasOnlineLocal: true,
      computerName: "MacBook Pro",
      agentName: "Claude Code",
      agentDetected: true,
      cloudUsage: usagePro,
    });
    assert.equal(localOnlinePro.defaultRuntime, "local");
    assert.deepEqual(localOnlinePro.local, {
      title: "Local",
      description: "Pauses when the computer sleeps",
      note: "MacBook Pro online · Claude Code",
      locked: false,
    });
    assert.deepEqual(localOnlinePro.cloud, {
      title: "Cloud computer",
      description: "Keeps working while the computer sleeps · 1 h a day",
      note: "Pro · 48 min left today",
      noteTone: "muted",
      locked: false,
    });
    assert.equal(
      resolveNewBotCreateDisabledReason({
        name: "Nova",
        runtime: "local",
        choice: localOnlinePro,
      }),
      undefined,
    );
    assert.equal(
      resolveNewBotCreateDisabledReason({
        name: "Nova",
        runtime: "cloud",
        choice: localOnlinePro,
      }),
      undefined,
    );

    // 2. Local offline + Pro available + agent detected (DeskBotNew env=cloudTrial)
    const localOfflinePro = resolveNewBotRuntimeChoice({
      hasOnlineLocal: false,
      computerName: "MacBook Pro",
      agentName: "Claude Code",
      agentDetected: true,
      cloudUsage: usagePro,
    });
    assert.equal(localOfflinePro.defaultRuntime, "cloud");
    assert.equal(localOfflinePro.local.note, "MacBook Pro offline · Claude Code");
    assert.equal(localOfflinePro.cloud.locked, false);
    assert.equal(localOfflinePro.cloud.note, "Pro · 48 min left today");
    assert.equal(localOfflinePro.cloud.upgradeLabel, undefined);

    // 3. Local online + Max available + agent detected
    const localOnlineMax = resolveNewBotRuntimeChoice({
      hasOnlineLocal: true,
      computerName: "MacBook Pro",
      agentName: "Codex",
      agentDetected: true,
      cloudUsage: usageMax,
    });
    assert.equal(localOnlineMax.defaultRuntime, "local");
    assert.equal(localOnlineMax.local.note, "MacBook Pro online · Codex");
    assert.deepEqual(localOnlineMax.cloud, {
      title: "Cloud computer",
      description: "Keeps working while the computer sleeps · 4 h a day",
      note: "Max · 3 h 12 min left today",
      noteTone: "muted",
      locked: false,
    });

    // 4. Local offline + Max available + agent not installed
    const localOfflineMaxNoAgent = resolveNewBotRuntimeChoice({
      hasOnlineLocal: false,
      computerName: "MacBook Pro",
      agentName: "Claude Code",
      agentDetected: false,
      cloudUsage: usageMax,
    });
    assert.equal(localOfflineMaxNoAgent.defaultRuntime, "cloud");
    assert.equal(
      localOfflineMaxNoAgent.local.note,
      "MacBook Pro offline · Claude Code not installed",
    );
    assert.equal(localOfflineMaxNoAgent.local.locked, false);
    assert.equal(
      resolveNewBotCreateDisabledReason({
        name: "Nova",
        runtime: "local",
        choice: localOfflineMaxNoAgent,
      }),
      undefined,
    );

    // 5. Local online + Free + agent detected (DeskBotNew env=cloudExhausted)
    const localOnlineFree = resolveNewBotRuntimeChoice({
      hasOnlineLocal: true,
      computerName: "MacBook Pro",
      agentName: "Claude Code",
      agentDetected: true,
      cloudUsage: usageFree,
    });
    assert.equal(localOnlineFree.defaultRuntime, "local");
    assert.deepEqual(localOnlineFree.cloud, {
      title: "Cloud computer",
      description: "Keeps working while the computer sleeps",
      note: "Not on Free",
      noteTone: "subtle",
      locked: true,
      upgradeLabel: "Upgrade to Pro",
      disabledReason: "Cloud computer is not included on Free.",
    });
    assert.equal(
      resolveNewBotCreateDisabledReason({
        name: "Nova",
        runtime: "cloud",
        choice: localOnlineFree,
      }),
      "Cloud computer is not included on Free.",
    );

    // 6. Local offline + Free + agent not installed -> still defaults to local & allows local create
    const localOfflineFreeNoAgent = resolveNewBotRuntimeChoice({
      hasOnlineLocal: false,
      computerName: "MacBook Pro",
      agentName: "Claude Code",
      agentDetected: false,
      cloudUsage: usageFree,
    });
    assert.equal(localOfflineFreeNoAgent.defaultRuntime, "local");
    assert.equal(localOfflineFreeNoAgent.cloud.locked, true);
    assert.equal(localOfflineFreeNoAgent.cloud.upgradeLabel, "Upgrade to Pro");
    assert.equal(
      localOfflineFreeNoAgent.local.note,
      "MacBook Pro offline · Claude Code not installed",
    );
    assert.equal(
      resolveNewBotCreateDisabledReason({
        name: "Nova",
        runtime: "local",
        choice: localOfflineFreeNoAgent,
      }),
      undefined,
    );

    // 7. Pro exhausted today (online & offline) -> locked, Upgrade to Max, Create disabled if cloud selected
    const proExhaustedOnline = resolveNewBotRuntimeChoice({
      hasOnlineLocal: true,
      computerName: "MacBook Pro",
      agentName: "Claude Code",
      agentDetected: true,
      cloudUsage: usageProExhausted,
    });
    assert.equal(proExhaustedOnline.defaultRuntime, "local");
    assert.deepEqual(proExhaustedOnline.cloud, {
      title: "Cloud computer",
      description: "Keeps working while the computer sleeps · 1 h a day",
      note: "Today's cloud time used up",
      noteTone: "subtle",
      locked: true,
      upgradeLabel: "Upgrade to Max",
      disabledReason: "Today's cloud computer time is used up.",
    });
    assert.equal(
      resolveNewBotCreateDisabledReason({
        name: "Nova",
        runtime: "cloud",
        choice: proExhaustedOnline,
      }),
      "Today's cloud computer time is used up.",
    );

    // 8. Max exhausted today -> locked, no higher plan upgrade link, Create disabled if cloud selected
    const maxExhaustedOffline = resolveNewBotRuntimeChoice({
      hasOnlineLocal: false,
      computerName: "MacBook Pro",
      agentName: "Claude Code",
      agentDetected: false,
      cloudUsage: usageMaxExhausted,
    });
    assert.equal(maxExhaustedOffline.defaultRuntime, "local");
    assert.equal(maxExhaustedOffline.cloud.locked, true);
    assert.equal(maxExhaustedOffline.cloud.note, "Today's cloud time used up");
    assert.equal(maxExhaustedOffline.cloud.upgradeLabel, undefined);
    assert.equal(
      resolveNewBotCreateDisabledReason({
        name: "Nova",
        runtime: "cloud",
        choice: maxExhaustedOffline,
      }),
      "Today's cloud computer time is used up.",
    );

    // 9. Signed-out / local-only (cloudUsage undefined) -> Cloud computer locked with Not on Free + Upgrade to Pro
    const signedOutLocal = resolveNewBotRuntimeChoice({
      hasOnlineLocal: true,
      computerName: "MacBook Pro",
      agentName: "Claude Code",
      agentDetected: false,
      cloudUsage: undefined,
    });
    assert.equal(signedOutLocal.defaultRuntime, "local");
    assert.equal(signedOutLocal.local.note, "MacBook Pro online · Claude Code not installed");
    assert.equal(signedOutLocal.cloud.locked, true);
    assert.equal(signedOutLocal.cloud.note, "Not on Free");
    assert.equal(signedOutLocal.cloud.upgradeLabel, "Upgrade to Pro");

    // 10. Empty name disables Create regardless of runtime; omitted agentName omits agent suffix cleanly
    assert.equal(
      resolveNewBotCreateDisabledReason({
        name: "   ",
        runtime: "local",
        choice: localOnlinePro,
      }),
      "Enter a name for this Bot.",
    );
    const withoutAgent = resolveNewBotRuntimeChoice({
      hasOnlineLocal: true,
      computerName: "MacBook Pro",
      cloudUsage: usagePro,
    });
    assert.equal(withoutAgent.local.note, "MacBook Pro online");
  });

  test("says what the answers in New Bot mean, in one sentence", () => {
    const choice = resolveNewBotRuntimeChoice({
      hasOnlineLocal: true,
      cloudUsage: {
        accountId: "acc_1",
        day: "2026-12-11",
        plan: "pro",
        limitSeconds: 3600,
        usedSeconds: 720,
        remainingSeconds: 2880,
        usageRatio: 0.2,
        warning80: false,
        exhausted: false,
        resetsAt: "2026-12-12T00:00:00.000Z",
        environments: [],
      },
    });
    const free = resolveNewBotRuntimeChoice({ hasOnlineLocal: true, cloudUsage: undefined });
    const computer = { name: "MacBook Pro", online: true };
    const offline = { name: "MacBook Pro", online: false };
    const local = { name: "Nova", runtime: "local" as const, computer, choice };
    const cloud = { ...local, runtime: "cloud" as const };

    assert.equal(newBotMeans(local), "Works while MacBook Pro is awake.");
    assert.equal(
      newBotMeans({ ...local, model: { means: "on your Codex plan" } }),
      "Works while MacBook Pro is awake, on your Codex plan.",
    );
    assert.equal(
      newBotMeans(cloud),
      "Works even when your computer sleeps. Pro · 48 min left today.",
    );

    // What keeps it from working is said before what is chosen.
    assert.equal(
      newBotMeans({ ...local, model: { means: undefined } }),
      "Nova cannot answer before it has one. You can choose it later.",
    );
    assert.equal(
      newBotMeans({ ...local, name: "  ", computer: offline, model: { means: undefined } }),
      "MacBook Pro is offline. It starts when it is back.",
    );
    assert.equal(
      newBotMeans({ ...cloud, computer: offline }),
      "MacBook Pro is offline, so Nova works on the Cloud computer. Pro · 48 min left today.",
    );
    assert.equal(
      newBotMeans({ ...local, computer: undefined }),
      "Nova needs a computer. Install Sigo on yours first.",
    );
    assert.equal(
      newBotMeans({ ...cloud, choice: free }),
      "Cloud computer is not included on Free.",
    );
  });
});
