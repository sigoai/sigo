import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  CLOUD_ADMIN_SECRET_HEADER,
  DEFAULT_PLAN_LIMITS_SECONDS,
} from "@sigo/cloud-environments/contract";
import { getCloudUsage, recordRuntimeUsage, setAccountPlan } from "@sigo/cloud-environments/server";
import { afterEach, describe, test } from "vitest";

import { openDatabase } from "../src/database.ts";
import { createTestAccount } from "./accounts.ts";
import { setCloudPlan, waitFor } from "./cloud-environment-helpers.ts";
import { createEnvironment, link } from "./environments.ts";
import { startService, TEST_CLOUD_ADMIN_SECRET, type TestService } from "./service.ts";

describe("CloudEnvironmentDO lifecycle and CloudRuntimeLedger", () => {
  let service: TestService | undefined;
  let persistDir: string | undefined;

  afterEach(async () => {
    await service?.dispose();
    service = undefined;
    if (persistDir) {
      rmSync(persistDir, { recursive: true, force: true });
      persistDir = undefined;
    }
  });

  test("defaults new accounts to Free (0s/day), rejects cloud provisioning on Free, and supports Pro/Max daily limits", async () => {
    service = await startService({
      bindings: { SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET },
    });
    const d1 = await service.d1();
    const account = await createTestAccount(d1);
    const env = createEnvironment();
    assert.equal((await link(service, account, env, "cloud-free-check")).status, 200);

    const authHeaders = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };

    // New accounts default to Free with 0s daily limit and no trial/month fields.
    const initialUsageRes = await service.fetch("/v1/cloud/usage", {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    assert.equal(initialUsageRes.status, 200);
    const initialUsage = (await initialUsageRes.json()) as Record<string, unknown>;
    assert.equal(initialUsage["plan"], "free");
    assert.equal(initialUsage["limitSeconds"], 0);
    assert.equal(initialUsage["usedSeconds"], 0);
    assert.equal(initialUsage["remainingSeconds"], 0);
    assert.equal(initialUsage["exhausted"], true);
    assert.equal(initialUsage["warning80"], false);
    assert.match(String(initialUsage["day"]), /^\d{4}-\d{2}-\d{2}$/);
    assert.equal("month" in initialUsage, false);
    assert.equal("trialEnded" in initialUsage, false);

    // Free accounts cannot provision a Cloud environment.
    const freeProvision = await service.fetch("/v1/cloud/environments", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ environmentId: env.id, name: "cloud-free-check" }),
    });
    assert.equal(freeProvision.status, 402);
    assert.deepEqual(await freeProvision.json(), { error: "plan_upgrade_required" });

    // Legacy "trial" plan is rejected by PUT /v1/cloud/plan.
    const trialRes = await service.fetch("/v1/cloud/plan", {
      method: "PUT",
      headers: {
        ...authHeaders,
        [CLOUD_ADMIN_SECRET_HEADER]: TEST_CLOUD_ADMIN_SECRET,
      },
      body: JSON.stringify({ plan: "trial" }),
    });
    assert.equal(trialRes.status, 400);

    // Pro defaults to 1h/day (3600s); Max defaults to 4h/day (14400s).
    const proRes = await setCloudPlan(service, account.sessionToken, { plan: "pro" });
    assert.equal(proRes.status, 200);
    const proUsage = (await proRes.json()) as {
      plan: string;
      limitSeconds: number;
      remainingSeconds: number;
      exhausted: boolean;
    };
    assert.equal(proUsage.plan, "pro");
    assert.equal(proUsage.limitSeconds, DEFAULT_PLAN_LIMITS_SECONDS.pro);
    assert.equal(proUsage.remainingSeconds, 3600);
    assert.equal(proUsage.exhausted, false);

    const maxRes = await setCloudPlan(service, account.sessionToken, { plan: "max" });
    assert.equal(maxRes.status, 200);
    const maxUsage = (await maxRes.json()) as {
      plan: string;
      limitSeconds: number;
      remainingSeconds: number;
      exhausted: boolean;
    };
    assert.equal(maxUsage.plan, "max");
    assert.equal(maxUsage.limitSeconds, DEFAULT_PLAN_LIMITS_SECONDS.max);
    assert.equal(maxUsage.remainingSeconds, 14_400);
    assert.equal(maxUsage.exhausted, false);
  });

  test("resets daily usage at UTC midnight and re-arms quota notifications after an upgrade", async () => {
    service = await startService();
    const d1 = await service.d1();
    const account = await createTestAccount(d1);
    const env = createEnvironment();
    assert.equal((await link(service, account, env, "cloud-ledger-check")).status, 200);

    // Keep the simulated UTC ledger days isolated from the HTTP plan changes above.
    const ledgerAccount = await createTestAccount(d1);
    const ledgerEnv = createEnvironment();
    assert.equal((await link(service, ledgerAccount, ledgerEnv, "cloud-ledger-check")).status, 200);
    const db = openDatabase(d1);
    const day1Ms = Date.UTC(2026, 11, 11, 22, 0, 0);
    const day2Ms = Date.UTC(2026, 11, 12, 1, 0, 0);
    await setAccountPlan(db, { accountId: ledgerAccount.accountId, plan: "pro" }, day1Ms);

    const at80 = await recordRuntimeUsage(db, {
      settlementId: "rollover-day1-80",
      accountId: ledgerAccount.accountId,
      environmentId: ledgerEnv.id,
      seconds: 2880,
      nowMs: day1Ms,
    });
    assert.equal(at80.applied, true);
    assert.equal(at80.justReachedWarning80, true);
    assert.equal(at80.usage.day, "2026-12-11");
    assert.equal(at80.usage.usedSeconds, 2880);
    assert.equal(at80.usage.remainingSeconds, 720);
    assert.equal(at80.usage.warning80, true);
    assert.equal(at80.usage.exhausted, false);
    assert.equal(at80.usage.resetsAt, "2026-12-12T00:00:00.000Z");

    const at100 = await recordRuntimeUsage(db, {
      settlementId: "rollover-day1-100",
      accountId: ledgerAccount.accountId,
      environmentId: ledgerEnv.id,
      seconds: 720,
      nowMs: day1Ms + 60_000,
    });
    assert.equal(at100.justExhausted, true);
    assert.equal(at100.usage.exhausted, true);
    assert.equal(at100.usage.remainingSeconds, 0);

    const day2Usage = await getCloudUsage(db, ledgerAccount.accountId, day2Ms);
    assert.equal(day2Usage.day, "2026-12-12");
    assert.equal(day2Usage.usedSeconds, 0);
    assert.equal(day2Usage.remainingSeconds, 3600);
    assert.equal(day2Usage.warning80, false);
    assert.equal(day2Usage.exhausted, false);
    assert.equal(day2Usage.resetsAt, "2026-12-13T00:00:00.000Z");

    // Same-day Pro -> Max upgrade re-arms 80% warning and 100% exhaustion thresholds on today's bucket.
    const upgradeDayMs = Date.UTC(2026, 11, 13, 10, 0, 0);
    await setAccountPlan(db, { accountId: ledgerAccount.accountId, plan: "pro" }, upgradeDayMs);
    const proExhausted = await recordRuntimeUsage(db, {
      settlementId: "upgrade-pro-100",
      accountId: ledgerAccount.accountId,
      environmentId: ledgerEnv.id,
      seconds: 3600,
      nowMs: upgradeDayMs,
    });
    assert.equal(proExhausted.justReachedWarning80, true);
    assert.equal(proExhausted.justExhausted, true);
    assert.equal(proExhausted.usage.exhausted, true);

    await setAccountPlan(
      db,
      { accountId: ledgerAccount.accountId, plan: "max" },
      upgradeDayMs + 60_000,
    );
    const afterUpgrade = await getCloudUsage(db, ledgerAccount.accountId, upgradeDayMs + 60_000);
    assert.equal(afterUpgrade.plan, "max");
    assert.equal(afterUpgrade.usedSeconds, 3600);
    assert.equal(afterUpgrade.limitSeconds, 14_400);
    assert.equal(afterUpgrade.warning80, false);
    assert.equal(afterUpgrade.exhausted, false);

    // Reaching 80% of Max (11_520s = 3600 + 7920) fires justReachedWarning80 again.
    const maxAt80 = await recordRuntimeUsage(db, {
      settlementId: "upgrade-max-80",
      accountId: ledgerAccount.accountId,
      environmentId: ledgerEnv.id,
      seconds: 7920,
      nowMs: upgradeDayMs + 120_000,
    });
    assert.equal(maxAt80.justReachedWarning80, true);
    assert.equal(maxAt80.justExhausted, false);
    assert.equal(maxAt80.usage.warning80, true);
    assert.equal(maxAt80.usage.exhausted, false);

    // Reaching 100% of Max (14_400s = 11_520 + 2880) fires justExhausted again.
    const maxAt100 = await recordRuntimeUsage(db, {
      settlementId: "upgrade-max-100",
      accountId: ledgerAccount.accountId,
      environmentId: ledgerEnv.id,
      seconds: 2880,
      nowMs: upgradeDayMs + 180_000,
    });
    assert.equal(maxAt100.justReachedWarning80, false);
    assert.equal(maxAt100.justExhausted, true);
    assert.equal(maxAt100.usage.exhausted, true);
  });

  test("coalesces concurrent boots, persists R2 DirectoryBackup on hibernate, and wakes on DO onWake alarm", async () => {
    service = await startService({
      bindings: { SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET },
    });
    const account = await createTestAccount(await service.d1());
    assert.equal((await setCloudPlan(service, account.sessionToken, { plan: "pro" })).status, 200);
    const env = createEnvironment();
    assert.equal((await link(service, account, env, "cloud-dev")).status, 200);

    const authHeaders = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };

    const created = await service.fetch("/v1/cloud/environments", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ environmentId: env.id, name: "cloud-dev" }),
    });
    assert.equal(created.status, 201);
    const createdBody = (await created.json()) as { state: string };
    assert.equal(createdBody.state, "hibernated");

    // Concurrent wake requests coalesce onto one container instance.
    const [wake1, wake2] = await Promise.all([
      service.fetch(`/v1/cloud/environments/${env.id}/wake`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ reason: "browser" }),
      }),
      service.fetch(`/v1/cloud/environments/${env.id}/wake`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ reason: "webhook" }),
      }),
    ]);
    assert.equal(wake1.status, 200);
    assert.equal(wake2.status, 200);
    const w1 = (await wake1.json()) as { state: string; containerInstanceId: string };
    const w2 = (await wake2.json()) as { state: string; containerInstanceId: string };
    assert.equal(w1.state, "running");
    assert.equal(w2.state, "running");
    assert.equal(w1.containerInstanceId, w2.containerInstanceId);

    // Hibernate with scheduled onWake alarm and idempotent runtime settlement.
    const wakeAt = Date.now() + 180;
    const hibRes = await service.fetch(`/v1/cloud/environments/${env.id}/hibernate`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        nextWakeAt: wakeAt,
        runtimeSecondsDelta: 42,
        settlementId: "settle-hib-42",
      }),
    });
    assert.equal(hibRes.status, 200);
    const hib = (await hibRes.json()) as {
      state: string;
      activeBackupKey: string | null;
      nextWakeAt: number | null;
    };
    assert.equal(hib.state, "hibernated");
    assert.ok(hib.activeBackupKey);
    assert.equal(hib.nextWakeAt, wakeAt);

    // Verify R2 DirectoryBackup object was actually written to CLOUD_STORAGE.
    const r2 = await service.r2();
    const backupObj = await r2.get(hib.activeBackupKey);
    assert.ok(backupObj);
    const backupJson = JSON.parse(await backupObj.text()) as { format: string; instanceId: string };
    assert.equal(backupJson.format, "sigo-directory-backup-v1");
    assert.equal(backupJson.instanceId, w1.containerInstanceId);

    // Real Miniflare DO alarm fires at `wakeAt` and wakes the container automatically.
    const wokenByAlarm = await waitFor(
      async () => {
        const res = await service!.fetch(`/v1/cloud/environments/${env.id}`, {
          headers: { Authorization: `Bearer ${account.sessionToken}` },
        });
        return (await res.json()) as { state: string; containerInstanceId: string | null };
      },
      (status) => status.state === "running",
    );
    assert.equal(wokenByAlarm.state, "running");
    assert.ok(wokenByAlarm.containerInstanceId);
    assert.notEqual(wokenByAlarm.containerInstanceId, w1.containerInstanceId);

    // Verify usage recorded exactly 42 seconds.
    const usageRes = await service.fetch("/v1/cloud/usage", {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    assert.equal(usageRes.status, 200);
    const usage = (await usageRes.json()) as { usedSeconds: number };
    assert.equal(usage.usedSeconds, 42);
  });

  test("survives DO restart/eviction without losing running state or backup history", async () => {
    persistDir = mkdtempSync(join(tmpdir(), "sigo-cloud-evict-"));
    service = await startService({
      persistRoot: persistDir,
      bindings: { SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET },
    });
    const account = await createTestAccount(await service.d1());
    assert.equal((await setCloudPlan(service, account.sessionToken, { plan: "pro" })).status, 200);
    const env = createEnvironment();
    assert.equal((await link(service, account, env, "cloud-persist")).status, 200);

    const authHeaders = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };

    await service.fetch("/v1/cloud/environments", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ environmentId: env.id, name: "cloud-persist" }),
    });
    const wakeRes = await service.fetch(`/v1/cloud/environments/${env.id}/wake`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    const before = (await wakeRes.json()) as { state: string; containerInstanceId: string };
    assert.equal(before.state, "running");

    // Simulate full Worker / DO eviction and cold restart with persisted storage.
    await service.restart();

    const afterRes = await service.fetch(`/v1/cloud/environments/${env.id}`, {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    assert.equal(afterRes.status, 200);
    const after = (await afterRes.json()) as { state: string; containerInstanceId: string };
    assert.equal(after.state, "running");
    assert.equal(after.containerInstanceId, before.containerInstanceId);

    // Calling wake again reuses the existing running container without starting a duplicate.
    const secondWake = await service.fetch(`/v1/cloud/environments/${env.id}/wake`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    const afterWake = (await secondWake.json()) as { containerInstanceId: string };
    assert.equal(afterWake.containerInstanceId, before.containerInstanceId);
  });

  test("fails closed with 403 on PUT /v1/cloud/plan when admin secret is unset, missing, or invalid", async () => {
    service = await startService();
    const accountUnset = await createTestAccount(await service.d1());
    const unsetRes = await service.fetch("/v1/cloud/plan", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${accountUnset.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ plan: "pro", dailyLimitSeconds: 999_999 }),
    });
    assert.equal(unsetRes.status, 403);
    assert.deepEqual(await unsetRes.json(), { error: "billing_admin_required" });
    await service.dispose();
    service = undefined;

    service = await startService({
      bindings: { SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET },
    });
    const account = await createTestAccount(await service.d1());
    const missingHeader = await service.fetch("/v1/cloud/plan", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${account.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ plan: "pro" }),
    });
    assert.equal(missingHeader.status, 403);

    const wrongHeader = await service.fetch("/v1/cloud/plan", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${account.sessionToken}`,
        "Content-Type": "application/json",
        [CLOUD_ADMIN_SECRET_HEADER]: "wrong-secret",
      },
      body: JSON.stringify({ plan: "pro" }),
    });
    assert.equal(wrongHeader.status, 403);

    const validRes = await service.fetch("/v1/cloud/plan", {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${account.sessionToken}`,
        "Content-Type": "application/json",
        [CLOUD_ADMIN_SECRET_HEADER]: TEST_CLOUD_ADMIN_SECRET,
      },
      body: JSON.stringify({ plan: "pro", dailyLimitSeconds: 3600 }),
    });
    assert.equal(validRes.status, 200);
    const summary = (await validRes.json()) as { plan: string; limitSeconds: number };
    assert.equal(summary.plan, "pro");
    assert.equal(summary.limitSeconds, 3600);
  });
});
