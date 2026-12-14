import assert from "node:assert/strict";
import { createHash, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  CLOUD_ADMIN_SECRET_HEADER,
  DEFAULT_PLAN_LIMITS_SECONDS,
  RELAY_PREVIEW_REQUEST,
  RELAY_PREVIEW_RESPONSE,
  sha256Hex,
  type CloudPlanTier,
} from "@sigo/cloud-environments/contract";
import { getCloudUsage, recordRuntimeUsage, setAccountPlan } from "@sigo/cloud-environments/server";
import { RELAY_PROTOCOL_V2 as RELAY_PROTOCOL } from "@sigo/relay/contract";
import { afterEach, describe, test } from "vitest";

import { openDatabase } from "../src/database.ts";
import { createTestAccount } from "./accounts.ts";
import { createEnvironment, link, unlink, type TestEnvironment } from "./environments.ts";
import { startService, TEST_CLOUD_ADMIN_SECRET, type TestService } from "./service.ts";

function signEnvRequest(
  environment: TestEnvironment,
  method: string,
  path: string,
  body: string,
  timestamp = Date.now(),
): string {
  const bodyDigest = createHash("sha256").update(body).digest("base64url");
  const message = `Sigo environment request v1\0${method}\0${path}\0${timestamp}\0${bodyDigest}`;
  const signature = sign("sha256", Buffer.from(message), {
    key: environment.signingKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `Sigo-Environment ${timestamp}.${signature}`;
}

async function waitFor<T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  timeoutMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let value = await read();
  while (!accept(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 40));
    value = await read();
  }
  return value;
}

async function setCloudPlan(
  service: TestService,
  sessionToken: string,
  body: { plan: CloudPlanTier; dailyLimitSeconds?: number },
): Promise<Response> {
  return service.fetch("/v1/cloud/plan", {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${sessionToken}`,
      "Content-Type": "application/json",
      [CLOUD_ADMIN_SECRET_HEADER]: TEST_CLOUD_ADMIN_SECRET,
    },
    body: JSON.stringify(body),
  });
}

describe("CloudEnvironmentDO lifecycle, CloudRuntimeLedger, and zero-wake snapshots", () => {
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

  test("meters idempotently, reports 80% warning, locks at 100%, and serves snapshots & migration export without waking", async () => {
    service = await startService({
      bindings: { SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET },
    });
    const account = await createTestAccount(await service.d1());
    const env = createEnvironment();
    assert.equal((await link(service, account, env, "cloud-quota")).status, 200);

    const authHeaders = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };

    // Configure a 100-second Pro daily bucket for deterministic quota testing.
    const planRes = await service.fetch("/v1/cloud/plan", {
      method: "PUT",
      headers: {
        ...authHeaders,
        [CLOUD_ADMIN_SECRET_HEADER]: TEST_CLOUD_ADMIN_SECRET,
      },
      body: JSON.stringify({ plan: "pro", dailyLimitSeconds: 100 }),
    });
    assert.equal(planRes.status, 200);

    await service.fetch("/v1/cloud/environments", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ environmentId: env.id, name: "cloud-quota" }),
    });
    const wakeRes = await service.fetch(`/v1/cloud/environments/${env.id}/wake`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(wakeRes.status, 200);

    // Upload encrypted BotPresenceSnapshot and R2 EncryptedBotReadSnapshot while running.
    const presencePath = `/v1/environments/${env.id}/bot-presence`;
    const presenceCiphertext = Buffer.from("OPAQUE_PRESENCE_CIPHERTEXT_V1").toString("base64url");
    const presenceBody = JSON.stringify({
      snapshotSeq: 1,
      keyId: "env-key-1",
      ciphertext: presenceCiphertext,
      updatedAt: Date.now(),
    });
    const putPresence = await service.fetch(presencePath, {
      method: "PUT",
      headers: {
        Authorization: signEnvRequest(env, "PUT", presencePath, presenceBody),
        "Content-Type": "application/json",
      },
      body: presenceBody,
    });
    assert.equal(putPresence.status, 200);

    // Replaying stale snapshotSeq=1 is rejected with 409 stale_snapshot.
    const replayPresence = await service.fetch(presencePath, {
      method: "PUT",
      headers: {
        Authorization: signEnvRequest(env, "PUT", presencePath, presenceBody),
        "Content-Type": "application/json",
      },
      body: presenceBody,
    });
    assert.equal(replayPresence.status, 409);

    const readPath = `/v1/environments/${env.id}/bots/bot-main/read-snapshot`;
    const readCiphertext = Buffer.from("OPAQUE_READ_SNAPSHOT_BLOB_V1").toString("base64url");
    const readHash = await sha256Hex(readCiphertext);
    const badHashBody = JSON.stringify({
      snapshotSeq: 1,
      contentHash: "0".repeat(64),
      ciphertext: readCiphertext,
      updatedAt: Date.now(),
    });
    const badHashRes = await service.fetch(readPath, {
      method: "PUT",
      headers: {
        Authorization: signEnvRequest(env, "PUT", readPath, badHashBody),
        "Content-Type": "application/json",
      },
      body: badHashBody,
    });
    assert.equal(badHashRes.status, 400);

    const readBody = JSON.stringify({
      snapshotSeq: 1,
      contentHash: readHash,
      ciphertext: readCiphertext,
      updatedAt: Date.now(),
    });
    const putRead = await service.fetch(readPath, {
      method: "PUT",
      headers: {
        Authorization: signEnvRequest(env, "PUT", readPath, readBody),
        "Content-Type": "application/json",
      },
      body: readBody,
    });
    assert.equal(putRead.status, 200);

    // Meter 80 seconds -> hits 80% warning, still running.
    const hb80 = await service.fetch(`/v1/cloud/environments/${env.id}/heartbeat`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ runtimeSecondsDelta: 80, settlementId: "settle-80" }),
    });
    assert.equal(hb80.status, 200);
    const hb80Body = (await hb80.json()) as {
      warning80: boolean;
      quotaExhausted: boolean;
      status: { state: string };
    };
    assert.equal(hb80Body.warning80, true);
    assert.equal(hb80Body.quotaExhausted, false);
    assert.equal(hb80Body.status.state, "running");

    // Replaying settlementId "settle-80" is idempotent and does not consume additional quota.
    const hb80Dup = await service.fetch(`/v1/cloud/environments/${env.id}/heartbeat`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ runtimeSecondsDelta: 80, settlementId: "settle-80" }),
    });
    assert.equal(hb80Dup.status, 200);
    const usageAt80 = (await (
      await service.fetch("/v1/cloud/usage", {
        headers: { Authorization: `Bearer ${account.sessionToken}` },
      })
    ).json()) as { usedSeconds: number; warning80: boolean; exhausted: boolean };
    assert.equal(usageAt80.usedSeconds, 80);
    assert.equal(usageAt80.warning80, true);
    assert.equal(usageAt80.exhausted, false);

    // Meter 25 more seconds -> crosses 100% exhaustion: flushes backup, stops container, locks quota.
    const hb105 = await service.fetch(`/v1/cloud/environments/${env.id}/heartbeat`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ runtimeSecondsDelta: 25, settlementId: "settle-105" }),
    });
    assert.equal(hb105.status, 200);
    const hb105Body = (await hb105.json()) as {
      quotaExhausted: boolean;
      status: { state: string; activeBackupKey: string | null; quotaExhausted: boolean };
    };
    assert.equal(hb105Body.quotaExhausted, true);
    assert.equal(hb105Body.status.state, "hibernated");
    assert.equal(hb105Body.status.quotaExhausted, true);
    assert.ok(hb105Body.status.activeBackupKey);

    // Waking is now blocked with HTTP 402 quota_exhausted.
    const blockedWake = await service.fetch(`/v1/cloud/environments/${env.id}/wake`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ reason: "browser" }),
    });
    assert.equal(blockedWake.status, 402);

    // Zero-wake reads still succeed while Hibernated AND 100% quota-locked!
    const gotPresence = await service.fetch(presencePath, {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    assert.equal(gotPresence.status, 200);
    const presenceData = (await gotPresence.json()) as {
      ciphertext: string;
      queuedCount: number;
      cloudState: string;
      quotaExhausted: boolean;
    };
    assert.equal(presenceData.ciphertext, presenceCiphertext);
    assert.equal(presenceData.queuedCount, 0);
    assert.equal(presenceData.cloudState, "hibernated");
    assert.equal(presenceData.quotaExhausted, true);

    const gotRead = await service.fetch(readPath, {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    assert.equal(gotRead.status, 200);
    const readData = (await gotRead.json()) as { ciphertext: string; contentHash: string };
    assert.equal(readData.ciphertext, readCiphertext);
    assert.equal(readData.contentHash, readHash);

    // Migration export (R2 DirectoryBackup download) remains unlocked at 100% quota exhaustion!
    const exportRes = await service.fetch(`/v1/cloud/environments/${env.id}/migration-export`, {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    assert.equal(exportRes.status, 200);
    assert.equal(exportRes.headers.get("X-Sigo-Backup-Key"), hb105Body.status.activeBackupKey);
    const exportBytes = new Uint8Array(await exportRes.arrayBuffer());
    assert.ok(exportBytes.byteLength > 0);

    // Confirm container remained hibernated throughout all zero-wake reads.
    const finalStatus = (await (
      await service.fetch(`/v1/cloud/environments/${env.id}`, {
        headers: { Authorization: `Bearer ${account.sessionToken}` },
      })
    ).json()) as { state: string };
    assert.equal(finalStatus.state, "hibernated");
  });

  test("serves generational R2 cold-archive pages with zero wake and stages E2E migration ciphertext in R2", async () => {
    service = await startService({
      bindings: { SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET },
    });
    const account = await createTestAccount(await service.d1());
    assert.equal((await setCloudPlan(service, account.sessionToken, { plan: "pro" })).status, 200);
    const env = createEnvironment();
    assert.equal((await link(service, account, env, "cloud-archive")).status, 200);

    const authHeaders = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };

    await service.fetch("/v1/cloud/environments", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ environmentId: env.id, name: "cloud-archive" }),
    });

    // Upload generational cold-archive page while Cloud environment is hibernated.
    const pagePath = `/v1/environments/${env.id}/bots/bot_alpha/read-snapshot/pages/page-1-50`;
    const pageCipher = Buffer.from("OPAQUE_ARCHIVE_PAGE_1_50").toString("base64url");
    const pageHash = await sha256Hex(pageCipher);
    const pageBody = JSON.stringify({
      contentHash: pageHash,
      ciphertext: pageCipher,
      updatedAt: Date.now(),
    });
    const putPage = await service.fetch(pagePath, {
      method: "PUT",
      headers: {
        Authorization: signEnvRequest(env, "PUT", pagePath, pageBody),
        "Content-Type": "application/json",
      },
      body: pageBody,
    });
    assert.equal(putPage.status, 200);

    // Reading the archive page succeeds with ZERO container wake.
    const getPage = await service.fetch(pagePath, {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    assert.equal(getPage.status, 200);
    const pageData = (await getPage.json()) as {
      pageId: string;
      ciphertext: string;
      contentHash: string;
    };
    assert.equal(pageData.pageId, "page-1-50");
    assert.equal(pageData.ciphertext, pageCipher);
    assert.equal(pageData.contentHash, pageHash);

    const status = (await (
      await service.fetch(`/v1/cloud/environments/${env.id}`, {
        headers: { Authorization: `Bearer ${account.sessionToken}` },
      })
    ).json()) as { state: string };
    assert.equal(status.state, "hibernated");

    // Stage, fetch, and delete E2E migration bundle ciphertext in R2.
    const migrationId = "77777777-7777-4777-8777-777777777777";
    const stageCipher = Buffer.from("OPAQUE_MIGRATION_BUNDLE_CIPHERTEXT").toString("base64url");
    const stageHash = await sha256Hex(stageCipher);
    const putStage = await service.fetch(`/v1/cloud/migrations/${migrationId}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({ contentHash: stageHash, ciphertext: stageCipher }),
    });
    assert.equal(putStage.status, 200);

    const getStage = await service.fetch(`/v1/cloud/migrations/${migrationId}`, {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    assert.equal(getStage.status, 200);
    const staged = (await getStage.json()) as { ciphertext: string; contentHash: string };
    assert.equal(staged.ciphertext, stageCipher);
    assert.equal(staged.contentHash, stageHash);

    const delStage = await service.fetch(`/v1/cloud/migrations/${migrationId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    assert.equal(delStage.status, 200);
    const afterDel = await service.fetch(`/v1/cloud/migrations/${migrationId}`, {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    assert.equal(afterDel.status, 404);

    // Zero-wake per-Bot E2E migration snapshot remains readable while Hibernated / offline.
    const migSnapPath = `/v1/environments/${env.id}/bots/bot_offline_mig/migration-snapshot`;
    const migCipher = Buffer.from("OPAQUE_OFFLINE_MIGRATION_SNAPSHOT_V1").toString("base64url");
    const migHash = await sha256Hex(migCipher);
    const migBody = JSON.stringify({
      snapshotSeq: 4,
      contentHash: migHash,
      ciphertext: migCipher,
      updatedAt: Date.now(),
    });
    const putMigSnap = await service.fetch(migSnapPath, {
      method: "PUT",
      headers: {
        Authorization: signEnvRequest(env, "PUT", migSnapPath, migBody),
        "Content-Type": "application/json",
      },
      body: migBody,
    });
    assert.equal(putMigSnap.status, 200);

    const getMigSnap = await service.fetch(migSnapPath, {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    assert.equal(getMigSnap.status, 200);
    const migSnapData = (await getMigSnap.json()) as {
      snapshotSeq: number;
      ciphertext: string;
      contentHash: string;
    };
    assert.equal(migSnapData.snapshotSeq, 4);
    assert.equal(migSnapData.ciphertext, migCipher);
    assert.equal(migSnapData.contentHash, migHash);
  });

  test("isolates Bot projections by Account across unlink and relink", async () => {
    const running = await startService();
    service = running;
    const db = await running.d1();
    const owner = await createTestAccount(db);
    const replacement = await createTestAccount(db);
    const env = createEnvironment();
    const base = `/v1/environments/${env.id}`;
    const paths = [
      `${base}/bot-presence`,
      `${base}/bots/bot_transfer/read-snapshot`,
      `${base}/bots/bot_transfer/read-snapshot/pages/page-one`,
      `${base}/bots/bot_transfer/migration-snapshot`,
    ];
    assert.equal((await link(running, owner, env)).status, 200);

    const legacyKey = `read-snapshots/${env.id}/bot_transfer/archive/unowned.enc`;
    const bucket = await running.r2();
    await bucket.put(legacyKey, "legacy ciphertext without Account provenance");
    const get = (path: string, token: string) =>
      running.fetch(path, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(
      (await get(`${base}/bots/bot_transfer/read-snapshot/pages/unowned`, owner.sessionToken))
        .status,
      404,
    );

    const publish = async (ciphertext: string, snapshotSeq: number) => {
      const body = JSON.stringify({
        ciphertext,
        snapshotSeq,
        contentHash: await sha256Hex(ciphertext),
        updatedAt: Date.now(),
      });
      for (const path of paths) {
        const reply = await running.fetch(path, {
          method: "PUT",
          headers: { Authorization: signEnvRequest(env, "PUT", path, body) },
          body,
        });
        assert.equal(reply.status, 200, await reply.text());
      }
    };
    const readAll = async (token: string, ciphertext: string) => {
      for (const path of paths) {
        const reply = await get(path, token);
        assert.equal(reply.status, 200, path);
        const data = await reply.json();
        assert.ok(data && typeof data === "object" && "ciphertext" in data, path);
        assert.equal(data.ciphertext, ciphertext, path);
      }
    };
    const formerCiphertext = Buffer.from("former Account").toString("base64url");
    const replacementCiphertext = Buffer.from("replacement Account").toString("base64url");
    const legacySnapshotKey = `read-snapshots/${env.id}/bot_transfer/seq-5.enc`;
    const legacyCiphertext = Buffer.from("legacy snapshot with Account provenance").toString(
      "base64url",
    );
    await bucket.put(legacySnapshotKey, legacyCiphertext);
    await db.batch([
      db
        .prepare("INSERT INTO bot_presence_snapshots VALUES (?, ?, 5, NULL, ?, 1)")
        .bind(env.id, owner.accountId, legacyCiphertext),
      db
        .prepare("INSERT INTO bot_read_snapshots VALUES (?, ?, ?, 'bot_transfer', 5, ?, ?, ?, 1)")
        .bind(
          env.id,
          env.id,
          owner.accountId,
          legacySnapshotKey,
          await sha256Hex(legacyCiphertext),
          legacyCiphertext.length,
        ),
    ]);
    for (const path of paths.slice(0, 2)) {
      const reply = await get(path, owner.sessionToken);
      assert.equal(reply.status, 200, path);
      assert.match(await reply.text(), new RegExp(legacyCiphertext), path);
    }
    await publish(formerCiphertext, 9);

    assert.equal((await unlink(running, owner, env.id)).status, 204);
    assert.equal((await link(running, owner, env)).status, 200);
    await readAll(owner.sessionToken, formerCiphertext);

    assert.equal((await unlink(running, owner, env.id)).status, 204);
    assert.equal((await link(running, replacement, env)).status, 200);
    for (const path of paths) {
      const reply = await get(path, replacement.sessionToken);
      assert.equal(reply.status, 404, path);
      assert.deepEqual(await reply.json(), { error: "snapshot_not_found" }, path);
    }
    await publish(replacementCiphertext, 1);
    await readAll(replacement.sessionToken, replacementCiphertext);
    for (const path of paths) assert.equal((await get(path, owner.sessionToken)).status, 404);

    assert.equal((await unlink(running, replacement, env.id)).status, 204);
    assert.equal((await link(running, owner, env)).status, 200);
    await readAll(owner.sessionToken, formerCiphertext);
    assert.ok(await bucket.head(legacyKey));
    assert.ok(await bucket.head(legacySnapshotKey));
  });

  test("proxies remote Live Preview requests through EnvironmentRelay with rewritten cookie/location paths and CSP sandbox", async () => {
    service = await startService();
    const account = await createTestAccount(await service.d1());
    const env = createEnvironment();
    assert.equal((await link(service, account, env, "remote-preview")).status, 200);

    // Offline environment returns 503.
    const offlineRes = await service.relayFetch(
      `/v1/environments/${env.id}/preview/redeem?grant=tok_1234567890123456`,
    );
    assert.equal(offlineRes.status, 503);

    // Connect a Host daemon control WebSocket that answers RELAY_PREVIEW_REQUEST frames.
    const wsRes = await service.dispatchRelay(
      `/v2/environments/${env.id}/host?key=${encodeURIComponent(env.publicKey)}`,
      {
        headers: {
          Upgrade: "websocket",
          "Sec-WebSocket-Protocol": RELAY_PROTOCOL,
          Origin: service.webOrigin,
        },
      },
    );
    assert.equal(wsRes.status, 101);
    const hostDaemon = wsRes.webSocket;
    assert.ok(hostDaemon);

    const ready = new Promise<void>((resolve) => {
      hostDaemon.addEventListener("message", (event) => {
        const text = typeof event.data === "string" ? event.data : "";
        if (text.startsWith("challenge ")) {
          const nonce = text.slice("challenge ".length);
          const sig = sign("sha256", Buffer.from(`Sigo relay v2 host\0${env.id}\0${nonce}`), {
            key: env.signingKey,
            dsaEncoding: "ieee-p1363",
          }).toString("base64url");
          hostDaemon.send(`proof ${sig}`);
        } else if (text === "ready") {
          resolve();
        } else if (text.startsWith(RELAY_PREVIEW_REQUEST)) {
          const req = JSON.parse(text.slice(RELAY_PREVIEW_REQUEST.length)) as {
            requestId: string;
            path: string;
          };
          if (req.path.startsWith("/preview/redeem")) {
            hostDaemon.send(
              RELAY_PREVIEW_RESPONSE +
                JSON.stringify({
                  requestId: req.requestId,
                  status: 302,
                  headers: {
                    Location: "/preview/app/aabbccddeeff001122334455/pay",
                    "Set-Cookie":
                      "sigo_preview_aabbccddeeff001122334455=secret_val; HttpOnly; SameSite=Lax; Path=/preview/app/aabbccddeeff001122334455/; Max-Age=900",
                  },
                  bodyBase64: "",
                }),
            );
          } else {
            hostDaemon.send(
              RELAY_PREVIEW_RESPONSE +
                JSON.stringify({
                  requestId: req.requestId,
                  status: 200,
                  headers: {
                    "Content-Type": "text/html; charset=utf-8",
                    "Cache-Control": "public, max-age=3600",
                  },
                  bodyBase64: Buffer.from("<h1>Remote Tunneled Preview</h1>").toString("base64"),
                }),
            );
          }
        }
      });
    });
    hostDaemon.accept();
    await ready;

    // 1. Redeem rewrites Location and Set-Cookie Path under /v1/environments/:id/preview/ with Secure flag.
    const redeemRes = await service.relayFetch(
      `/v1/environments/${env.id}/preview/redeem?grant=tok_1234567890123456`,
    );
    assert.equal(redeemRes.status, 302);
    assert.equal(
      redeemRes.headers.get("location"),
      `/v1/environments/${env.id}/preview/app/aabbccddeeff001122334455/pay`,
    );
    const setCookie = redeemRes.headers.get("set-cookie") ?? "";
    assert.ok(
      setCookie.includes(`Path=/v1/environments/${env.id}/preview/app/aabbccddeeff001122334455/`),
    );
    assert.ok(setCookie.includes("Secure"));

    // 2. Proxied preview enforces CSP sandbox and no-store regardless of upstream headers.
    const appRes = await service.relayFetch(
      `/v1/environments/${env.id}/preview/app/aabbccddeeff001122334455/pay`,
      { headers: { Cookie: setCookie.split(";")[0] ?? "" } },
    );
    assert.equal(appRes.status, 200);
    assert.equal(appRes.headers.get("cache-control"), "no-store");
    assert.equal(appRes.headers.get("referrer-policy"), "no-referrer");
    assert.equal(appRes.headers.get("x-content-type-options"), "nosniff");
    assert.ok(appRes.headers.get("content-security-policy")?.includes("sandbox"));
    assert.ok((await appRes.text()).includes("Remote Tunneled Preview"));

    hostDaemon.close();
  });
});
