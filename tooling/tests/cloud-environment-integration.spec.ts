import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { TEST_CLOUD_ADMIN_SECRET } from "../../apps/server/test/service.ts";
import {
  createBot,
  exportBotMigration,
  getBot,
  getBotSnapshotKey,
  importBotMigration,
  listLocalTasks,
  publishBotSnapshots,
  saveBotDocument,
  sendBotMessage,
} from "../../contexts/bots/src/client.ts";
import {
  botPresenceSnapshotPlaintextSchema,
  botReadArchivePagePlaintextSchema,
  botReadSnapshotPlaintextSchema,
} from "../../contexts/bots/src/contract.ts";
import {
  createCloudEnvironment,
  deleteEncryptedMigrationBundle,
  fetchBotPresenceSnapshot,
  fetchBotReadArchivePage,
  fetchBotReadSnapshot,
  fetchCloudUsage,
  fetchEncryptedMigrationBundle,
  repointWebhookRouteClient,
  stageEncryptedMigrationBundle,
  updateCloudPlan,
  type CloudClientOptions,
} from "../../contexts/cloud-environments/src/client.ts";
import {
  botArchivePageAad,
  botPresenceSnapshotAad,
  botReadSnapshotAad,
  decryptE2eJson,
  generateIngressKeyPair,
  openWebhookPayload,
  sealWebhookPayload,
  sha256Hex,
  WEBHOOK_ROUTES_PATH,
} from "../../contexts/cloud-environments/src/contract.ts";
import {
  createRoutine,
  ingestSealedWebhook,
  listRoutines,
  updateRoutine,
} from "../../contexts/routines/src/client.ts";
import { startLocalService } from "./account-fixture.ts";
import { seedPresentedTask, seedRunningTask } from "./bot-store-seed.ts";
import {
  createPatToken,
  startBlackBoxDaemonLinkedToRelay,
  waitForBotIdle,
  type BlackBoxDaemonHarness,
} from "./cloud-environment-fixture.ts";
import { readBotWithMain } from "./proto-backend/bot-read.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";

test.describe("Host daemon + Miniflare Relay CloudEnvironmentDO integration (SIGO-379, SIGO-867)", () => {
  test.setTimeout(120_000);

  test("enforces zero plaintext in Relay D1/R2, zero container wakes on hibernated & quota-exhausted reads (including R2 cold archive pages), and full E2E encrypted Local <-> Cloud migration with atomic webhook repointing", async () => {
    const root = mkdtempSync(join(tmpdir(), "sigo-cloud-int-"));
    const { service } = await startLocalService({
      webOrigin: "http://127.0.0.1:5173",
      bindings: { SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET },
    });
    let localComp: BlackBoxDaemonHarness | undefined;
    let cloudComp: BlackBoxDaemonHarness | undefined;

    try {
      const account = await createTestAccount(await service.d1());
      const patToken = await createPatToken(service, account.sessionToken);
      const cloudOptions: CloudClientOptions = {
        serviceOrigin: service.origin.origin,
        bearerToken: account.sessionToken,
      };

      localComp = await startBlackBoxDaemonLinkedToRelay({
        root,
        name: "MacBook-Pro",
        relayOrigin: service.origin.origin,
        patToken,
        hotWindowSize: 2,
        archivePageSize: 2,
      });
      cloudComp = await startBlackBoxDaemonLinkedToRelay({
        root,
        name: "cloud-1",
        relayOrigin: service.origin.origin,
        patToken,
        hotWindowSize: 2,
        archivePageSize: 2,
      });

      // Upgrade account to Pro before provisioning cloud-1 (ADR-0046).
      await updateCloudPlan(
        { ...cloudOptions, adminSecret: TEST_CLOUD_ADMIN_SECRET },
        { plan: "pro" },
      );

      const provisioned = await createCloudEnvironment(cloudOptions, {
        environmentId: cloudComp.environmentId,
        name: "cloud-1",
      });
      expect(provisioned.state).toBe("hibernated");

      // ---- Part 1: E2E Encrypted Snapshots & Generational R2 Cold-Archive Pages ----
      const secretSoul = "TOP_SECRET_SOUL_9921_NEVER_IN_RELAY";
      const secretMemory = "TOP_SECRET_MEMORY_4482_NEVER_IN_RELAY";
      const secretMsg1 = "TOP_SECRET_MSG_ALPHA_1111";
      const secretMsg2 = "TOP_SECRET_MSG_BETA_2222";
      const secretMsg3 = "TOP_SECRET_MSG_GAMMA_3333";

      const created = await createBot(cloudComp.rpc, {
        name: "Iris",
        preset: "blank",
        runtime: "cloud",
        avatar: { seed: 1, tone: 1 },
      });
      const cloudBotId = created.bot.id;

      await saveBotDocument(cloudComp.rpc, cloudBotId, "soul", `# SOUL\n${secretSoul}\n`);
      await saveBotDocument(cloudComp.rpc, cloudBotId, "memory", `# MEMORY\n- ${secretMemory}\n`);
      await sendBotMessage(cloudComp.rpc, {
        conversationId: created.bot.ownerConversationId,
        botId: cloudBotId,
        text: secretMsg1,
        operationId: "op-1",
      });
      await waitForBotIdle(cloudComp.rpc, cloudBotId);
      await sendBotMessage(cloudComp.rpc, {
        conversationId: created.bot.ownerConversationId,
        botId: cloudBotId,
        text: secretMsg2,
        operationId: "op-2",
      });
      await waitForBotIdle(cloudComp.rpc, cloudBotId);
      await sendBotMessage(cloudComp.rpc, {
        conversationId: created.bot.ownerConversationId,
        botId: cloudBotId,
        text: secretMsg3,
        operationId: "op-3",
      });
      await waitForBotIdle(cloudComp.rpc, cloudBotId);

      // Publish E2E-encrypted snapshots from Host daemon -> real Miniflare Relay/R2/D1.
      const pubRes = await publishBotSnapshots(cloudComp.rpc);
      expect(pubRes.published).toBe(true);
      expect(pubRes.botsPublished).toBe(1);

      const snapKey = await getBotSnapshotKey(cloudComp.rpc);

      // Exhaust 100% daily cloud quota while cloud-1 remains Hibernated.
      await updateCloudPlan(
        { ...cloudOptions, adminSecret: TEST_CLOUD_ADMIN_SECRET },
        { plan: "pro", dailyLimitSeconds: 60 },
      );
      const exhaustRes = await service.fetch(
        `/v1/cloud/environments/${cloudComp.environmentId}/heartbeat`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${account.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            runtimeSecondsDelta: 120,
            settlementId: "settle-exhaust-e2e",
          }),
        },
      );
      expect(exhaustRes.status).toBe(200);
      const usageAfterExhaust = await fetchCloudUsage(cloudOptions);
      expect(usageAfterExhaust.exhausted).toBe(true);

      // Verify ZERO plaintext anywhere in Relay R2 or D1.
      const r2 = await service.r2();
      const listedR2 = await r2.list();
      expect(listedR2.objects.length).toBeGreaterThanOrEqual(2);
      const forbiddenPlaintext = [
        secretSoul,
        secretMemory,
        secretMsg1,
        secretMsg2,
        secretMsg3,
        "Iris",
      ];
      for (const obj of listedR2.objects) {
        const body = await (await r2.get(obj.key))!.text();
        for (const secret of forbiddenPlaintext) {
          expect(body).not.toContain(secret);
        }
      }

      const d1 = await service.d1();
      const presenceRows = await d1
        .prepare(
          "SELECT * FROM account_bot_presence_snapshots WHERE account_id = ? AND environment_id = ?",
        )
        .bind(account.accountId, cloudComp.environmentId)
        .all();
      expect(presenceRows.results.length).toBeGreaterThanOrEqual(1);
      const readRows = await d1
        .prepare(
          "SELECT * FROM account_bot_read_snapshots WHERE account_id = ? AND environment_id = ?",
        )
        .bind(account.accountId, cloudComp.environmentId)
        .all();
      expect(readRows.results.length).toBeGreaterThanOrEqual(1);
      for (const row of [...presenceRows.results, ...readRows.results]) {
        const serialized = JSON.stringify(row);
        for (const secret of forbiddenPlaintext) {
          expect(serialized).not.toContain(secret);
        }
      }

      // Trusted client reads presence + read snapshot + R2 cold-archive pages with ZERO container wake.
      const presenceEnv = await fetchBotPresenceSnapshot(
        cloudOptions,
        cloudComp.environmentId,
        snapKey.keyBase64Url,
      );
      expect(presenceEnv).not.toBeNull();
      expect(presenceEnv!.cloudState).toBe("hibernated");
      expect(presenceEnv!.quotaExhausted).toBe(true);

      const presencePlain = botPresenceSnapshotPlaintextSchema.parse(
        await decryptE2eJson({
          keyBase64Url: snapKey.keyBase64Url,
          aad: botPresenceSnapshotAad(cloudComp.environmentId, presenceEnv!.snapshotSeq),
          ciphertext: presenceEnv!.ciphertext,
        }),
      );
      expect(presencePlain.bots.some((b) => b.id === cloudBotId && b.name === "Iris")).toBe(true);

      // An account session without the snapshot key gets the counts and no ciphertext.
      const untrusted = await fetchBotPresenceSnapshot(cloudOptions, cloudComp.environmentId);
      expect(untrusted?.ciphertext).toBe("");
      expect(
        await fetchBotReadSnapshot(cloudOptions, cloudComp.environmentId, cloudBotId),
      ).toBeNull();

      const readEnv = await fetchBotReadSnapshot(
        cloudOptions,
        cloudComp.environmentId,
        cloudBotId,
        snapKey.keyBase64Url,
      );
      expect(readEnv).not.toBeNull();
      const readPlain = botReadSnapshotPlaintextSchema.parse(
        await decryptE2eJson({
          keyBase64Url: snapKey.keyBase64Url,
          aad: botReadSnapshotAad(cloudComp.environmentId, cloudBotId, readEnv!.snapshotSeq),
          ciphertext: readEnv!.ciphertext,
        }),
      );
      expect(readPlain.documents.find((d) => d.kind === "soul")?.content).toContain(secretSoul);
      expect(readPlain.documents.find((d) => d.kind === "memory")?.content).toContain(secretMemory);
      expect(readPlain.archivePages.length).toBeGreaterThanOrEqual(1);

      const archivedItems = [];
      for (const pageRef of readPlain.archivePages) {
        const archiveEnv = await fetchBotReadArchivePage(
          cloudOptions,
          cloudComp.environmentId,
          cloudBotId,
          pageRef.pageId,
          snapKey.keyBase64Url,
        );
        expect(archiveEnv).not.toBeNull();
        const archivePlain = botReadArchivePagePlaintextSchema.parse(
          await decryptE2eJson({
            keyBase64Url: snapKey.keyBase64Url,
            aad: botArchivePageAad(cloudComp.environmentId, cloudBotId, pageRef.pageId),
            ciphertext: archiveEnv!.ciphertext,
          }),
        );
        archivedItems.push(...archivePlain.items);
      }
      expect(
        archivedItems.some((item) => item.kind === "user_message" && item.text === secretMsg1),
      ).toBe(true);

      // Confirm CloudEnvironmentDO remained strictly Hibernated (ZERO container wakes).
      const envStatusSchema = z.object({
        state: z.string(),
        containerInstanceId: z.string().nullable(),
      });
      const envStatusAfterReads = envStatusSchema.parse(
        await (
          await service.fetch(`/v1/cloud/environments/${cloudComp.environmentId}`, {
            headers: { Authorization: `Bearer ${account.sessionToken}` },
          })
        ).json(),
      );
      expect(envStatusAfterReads.state).toBe("hibernated");
      expect(envStatusAfterReads.containerInstanceId).toBeNull();

      // ---- Part 2: E2E Encrypted Local -> Cloud Migration + Atomic Webhook Repointing ----
      await updateCloudPlan(
        { ...cloudOptions, adminSecret: TEST_CLOUD_ADMIN_SECRET },
        { plan: "pro", dailyLimitSeconds: 3600 },
      );

      const localBotCreated = await createBot(localComp.rpc, {
        name: "SentryBot",
        preset: "blank",
        runtime: "local",
        avatar: { seed: 3, tone: 2 },
      });
      const localBotId = localBotCreated.bot.id;
      const migSoulSecret = "MIGRATION_SOUL_SECRET_5512";
      const migMemorySecret = "MIGRATION_MEMORY_SECRET_6623";
      await saveBotDocument(localComp.rpc, localBotId, "soul", `# SOUL\n${migSoulSecret}`);
      await saveBotDocument(localComp.rpc, localBotId, "memory", `# MEMORY\n- ${migMemorySecret}`);

      const webhookHmacSecret = "whsec_migration_hmac_secret_9900";
      const createdRoutine = await createRoutine(localComp.rpc, {
        botId: localBotId,
        name: "Sentry Webhook",
        trigger: {
          kind: "webhook",
          hmacHeader: "x-sigo-signature",
          hmacSecret: webhookHmacSecret,
        },
        instructions: "Investigate incoming Sentry error.",
      });
      expect(createdRoutine.oneTimeWebhookUrl).toMatch(/\/wh\/wh_/);
      const externalWebhookToken = createdRoutine.oneTimeWebhookUrl!.split("/wh/")[1]!;
      const tokenHash = await sha256Hex(externalWebhookToken);

      expect(createdRoutine.routine.trigger?.kind).toBe("webhook");
      if (createdRoutine.routine.trigger?.kind !== "webhook") {
        throw new Error("Expected webhook trigger.");
      }
      const initialRouteId = createdRoutine.routine.trigger.routeId;
      const initialLocalKeys = await generateIngressKeyPair();

      const regRes = await service.fetch(WEBHOOK_ROUTES_PATH, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${account.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          routeId: initialRouteId,
          botId: localBotId,
          environmentId: localComp.environmentId,
          tokenHash,
          ingressPublicKey: initialLocalKeys.publicKey,
        }),
      });
      expect(regRes.status).toBe(200);

      // One Task whose agent still works, and one whose result waits for the owner.
      const runningTask = seedRunningTask(localComp.stateDir, {
        botId: localBotId,
        title: "Active triage job",
      });
      const pendingAcceptanceTask = seedPresentedTask(localComp.stateDir, {
        botId: localBotId,
        title: "Approve PR #88",
        summary: "The fix is on its branch",
      });

      const waitExport = await exportBotMigration(localComp.rpc, {
        botId: localBotId,
        targetEnvironmentId: cloudComp.environmentId,
        targetRuntime: "cloud",
        activeTaskMode: "wait",
      });
      expect(waitExport.status).toBe("active_tasks_running");
      if (waitExport.status !== "active_tasks_running") throw new Error("Expected active tasks");
      expect(waitExport.activeTasks.map((t) => t.id)).toContain(runningTask.id);
      expect(waitExport.pendingAcceptanceCount).toBe(1);

      const readyExport = await exportBotMigration(localComp.rpc, {
        botId: localBotId,
        targetEnvironmentId: cloudComp.environmentId,
        targetRuntime: "cloud",
        activeTaskMode: "interrupt",
      });
      expect(readyExport.status).toBe("ready");
      if (readyExport.status !== "ready") throw new Error("Expected ready export");
      expect(readyExport.interruptedTaskIds).toContain(runningTask.id);
      // The result that waits, and the question how to go on with the Task that was stopped.
      expect(readyExport.pendingAcceptancePreservedCount).toBe(2);

      await stageEncryptedMigrationBundle(cloudOptions, readyExport.migrationId, {
        ciphertext: readyExport.ciphertext,
        contentHash: readyExport.contentHash,
      });

      const r2MigObj = await r2.get(
        `migrations/${account.accountId}/${readyExport.migrationId}.enc`,
      );
      expect(r2MigObj).not.toBeNull();
      const r2MigBody = await r2MigObj!.text();
      expect(r2MigBody).not.toContain(migSoulSecret);
      expect(r2MigBody).not.toContain(migMemorySecret);
      expect(r2MigBody).not.toContain("SentryBot");

      const fetchedStage = await fetchEncryptedMigrationBundle(
        cloudOptions,
        readyExport.migrationId,
      );
      expect(fetchedStage).not.toBeNull();

      const imported = await importBotMigration(cloudComp.rpc, {
        migrationId: readyExport.migrationId,
        botId: readyExport.botId,
        sourceEnvironmentId: readyExport.sourceEnvironmentId,
        targetRuntime: "cloud",
        ciphertext: fetchedStage!.ciphertext,
        contentHash: fetchedStage!.contentHash,
        keyBase64Url: readyExport.keyBase64Url,
      });

      expect(imported.bot.runtime).toBe("cloud");
      expect(imported.importedRoutinesCount).toBe(1);
      expect(imported.importedTasksCount).toBe(2);
      expect(imported.webhookRoutesToRepoint).toHaveLength(1);

      const migratedDetail = await readBotWithMain(cloudComp.rpc, localBotId);
      expect(migratedDetail.documents.find((d) => d.kind === "soul")?.content).toContain(
        migSoulSecret,
      );
      expect(migratedDetail.documents.find((d) => d.kind === "memory")?.content).toContain(
        migMemorySecret,
      );
      expect(
        migratedDetail.items.some(
          (item) => item.kind === "activity_summary" && item.label.startsWith("Migrated from "),
        ),
      ).toBe(true);
      const { tasks: movedTasks } = await listLocalTasks(cloudComp.rpc, localBotId);
      const states = Object.fromEntries(movedTasks.map(({ id, state }) => [id, state]));
      expect(states).toEqual({
        [runningTask.id]: "needs_you",
        [pendingAcceptanceTask.id]: "needs_you",
      });

      const destRoutines = await listRoutines(cloudComp.rpc, { botId: localBotId });
      expect(destRoutines.routines.some((r) => r.name === "Sentry Webhook")).toBe(true);

      // Atomically repoint the Webhook route in real Miniflare Relay WITHOUT changing external URL.
      const repointTarget = imported.webhookRoutesToRepoint[0]!;
      expect(repointTarget.targetEnvironmentId).toBe(cloudComp.environmentId);
      await repointWebhookRouteClient(cloudOptions, repointTarget.routeId, {
        targetEnvironmentId: repointTarget.targetEnvironmentId,
        targetIngressPublicKey: repointTarget.targetIngressPublicKey,
      });

      await deleteEncryptedMigrationBundle(cloudOptions, readyExport.migrationId);
      expect(
        await r2.get(`migrations/${account.accountId}/${readyExport.migrationId}.enc`),
      ).toBeNull();

      // External webhook URL `/wh/<SAME_TOKEN>` now seals and routes directly to Cloud Host daemon.
      const webhookPayload = JSON.stringify({ event: "sentry.issue", issueId: "PAY-404" });
      const inboundRes = await service.fetch(`/wh/${externalWebhookToken}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: webhookPayload,
      });
      expect(inboundRes.status).toBe(202);

      const routeRow = await d1
        .prepare("SELECT environment_id, ingress_public_key FROM webhook_routes WHERE route_id = ?")
        .bind(repointTarget.routeId)
        .first<{ environment_id: string; ingress_public_key: string }>();
      expect(routeRow?.environment_id).toBe(cloudComp.environmentId);
      expect(routeRow?.ingress_public_key).toBe(repointTarget.targetIngressPublicKey);

      const receivedAt = Date.now();
      const hmacSignature = createHmac("sha256", webhookHmacSecret)
        .update(webhookPayload)
        .digest("hex");
      const sealedEnvelope = await sealWebhookPayload({
        ingressPublicKey: repointTarget.targetIngressPublicKey,
        routeId: repointTarget.routeId,
        payload: {
          method: "POST",
          path: "/wh/redacted",
          query: "",
          headers: {
            "content-type": "application/json",
            "x-sigo-signature": `sha256=${hmacSignature}`,
          },
          bodyBase64: Buffer.from(webhookPayload, "utf8").toString("base64"),
          receivedAt,
        },
      });
      expect(sealedEnvelope.ciphertext).not.toContain("PAY-404");
      const deliver = () =>
        ingestSealedWebhook(cloudComp!.rpc, {
          delivery: {
            deliveryId: randomUUID(),
            routeId: repointTarget.routeId,
            botId: localBotId,
            receivedAt,
            box: sealedEnvelope,
          },
        });
      // The secret stays behind on a move, so deliveries fail closed until it is entered again.
      expect((await deliver()).outcome).not.toBe("processed");
      const moved = destRoutines.routines.find((r) => r.name === "Sentry Webhook")!;
      await updateRoutine(cloudComp.rpc, {
        routineId: moved.id,
        trigger: {
          kind: "webhook",
          hmacHeader: "x-sigo-signature",
          hmacSecret: webhookHmacSecret,
        },
      });
      const ingested = await deliver();
      expect(ingested.ack).toBe(true);
      expect(ingested.outcome).toBe("processed");
      expect(typeof openWebhookPayload).toBe("function");
    } finally {
      await localComp?.close();
      await cloudComp?.close();
      await service.dispose();
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  test("exports a Bot from one Computer and imports it into another directly through migration routes, failing closed on hash mismatch or wrong key", async () => {
    const root = mkdtempSync(join(tmpdir(), "sigo-bot-mig-routes-"));
    const { service } = await startLocalService({
      webOrigin: "http://127.0.0.1:5173",
      bindings: { SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET },
    });
    let compA: BlackBoxDaemonHarness | undefined;
    let compB: BlackBoxDaemonHarness | undefined;

    try {
      const account = await createTestAccount(await service.d1());
      const patToken = await createPatToken(service, account.sessionToken);
      compA = await startBlackBoxDaemonLinkedToRelay({
        root,
        name: "Computer-A",
        relayOrigin: service.origin.origin,
        patToken,
      });
      compB = await startBlackBoxDaemonLinkedToRelay({
        root,
        name: "Computer-B",
        relayOrigin: service.origin.origin,
        patToken,
      });

      const created = await createBot(compA.rpc, {
        name: "RouteMigrator",
        preset: "blank",
        runtime: "local",
        avatar: { seed: 4, tone: 3 },
      });
      const botId = created.bot.id;
      await saveBotDocument(compA.rpc, botId, "soul", "# SOUL\nRoute migration proof");
      await saveBotDocument(compA.rpc, botId, "memory", "# MEMORY\n- Preserve notes");

      // Direct route call to `/api/bots/migration/export` (not UI).
      const exportedRaw = await compA.postOwner(BOT_API_PATHS.exportMigration, {
        botId,
        targetEnvironmentId: compB.environmentId,
        targetRuntime: "local",
      });
      expect(exportedRaw.status).toBe(200);
      const exported = z
        .object({
          status: z.literal("ready"),
          migrationId: z.string(),
          botId: z.string(),
          sourceEnvironmentId: z.string(),
          ciphertext: z.string(),
          contentHash: z.string(),
          keyBase64Url: z.string(),
        })
        .parse(exportedRaw.json);

      // Fail closed on tampered contentHash.
      const badHash = await compB.postOwner(BOT_API_PATHS.importMigration, {
        migrationId: exported.migrationId,
        botId: exported.botId,
        sourceEnvironmentId: exported.sourceEnvironmentId,
        targetRuntime: "local",
        ciphertext: exported.ciphertext,
        contentHash: "0".repeat(64),
        keyBase64Url: exported.keyBase64Url,
      });
      expect(badHash.status).toBe(400);
      expect(z.object({ error: z.string() }).parse(badHash.json).error).toBe("hash_mismatch");

      // Fail closed on wrong decryption key.
      const wrongKey = randomBytes(32).toString("base64url");
      const badKey = await compB.postOwner(BOT_API_PATHS.importMigration, {
        migrationId: exported.migrationId,
        botId: exported.botId,
        sourceEnvironmentId: exported.sourceEnvironmentId,
        targetRuntime: "local",
        ciphertext: exported.ciphertext,
        contentHash: exported.contentHash,
        keyBase64Url: wrongKey,
      });
      expect(badKey.status).toBe(400);
      expect(z.object({ error: z.string() }).parse(badKey.json).error).toBe("decryption_failed");

      // Valid direct route call to `/api/bots/migration/import` succeeds.
      const importedRaw = await compB.postOwner(BOT_API_PATHS.importMigration, {
        migrationId: exported.migrationId,
        botId: exported.botId,
        sourceEnvironmentId: exported.sourceEnvironmentId,
        targetRuntime: "local",
        ciphertext: exported.ciphertext,
        contentHash: exported.contentHash,
        keyBase64Url: exported.keyBase64Url,
      });
      expect(importedRaw.status).toBe(200);
      const destBot = await getBot(compB.rpc, botId);
      expect(destBot.bot.name).toBe("RouteMigrator");
      expect(destBot.documents.find((d) => d.kind === "soul")?.content).toContain(
        "Route migration proof",
      );
      expect(destBot.documents.find((d) => d.kind === "memory")?.content).toContain(
        "Preserve notes",
      );
    } finally {
      await compA?.close();
      await compB?.close();
      await service.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
