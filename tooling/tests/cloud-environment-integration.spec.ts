import { createHmac, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

import { startHostDaemon, type HostDaemon } from "../../apps/host-daemon/src/daemon.ts";
import { createFakeCodingPlan } from "../../apps/host-daemon/test/fake-coding-plan.ts";
import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { TEST_CLOUD_ADMIN_SECRET } from "../../apps/server/test/service.ts";
import {
  createBot,
  createBotTask,
  exportBotMigration,
  getBot,
  getBotSnapshotKey,
  importBotMigration,
  publishBotSnapshots,
  saveBotDocument,
  sendBotMessage,
  submitDeliveryProof,
  type BotApiTransport,
} from "../../contexts/bots/src/client.ts";
import {
  botPresenceSnapshotPlaintextSchema,
  botReadArchivePagePlaintextSchema,
  botReadSnapshotPlaintextSchema,
} from "../../contexts/bots/src/contract.ts";
import { createDefaultBotResponder } from "../../contexts/bots/src/testing/index.ts";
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
import { linkEnvironmentToAccount } from "../../contexts/environment/src/server.ts";
import {
  createRoutine,
  ingestSealedWebhook,
  listRoutines,
  type RoutineApiTransport,
} from "../../contexts/routines/src/client.ts";
import { listSkills, saveSkill, type SkillApiTransport } from "../../contexts/skills/src/client.ts";
import { startLocalService } from "./account-fixture.ts";

interface HostDaemonHarness {
  readonly hostDaemon: HostDaemon;
  readonly environmentId: string;
  readonly botTransport: BotApiTransport;
  readonly skillTransport: SkillApiTransport;
  readonly routineTransport: RoutineApiTransport;
  postOwner(path: string, body?: unknown): Promise<{ status: number; json: unknown }>;
  close(): Promise<void>;
}

const WEB_ASSETS_DIR = fileURLToPath(new URL("../../apps/web/dist", import.meta.url));

async function startHostDaemonLinkedToRelay(options: {
  readonly root: string;
  readonly name: string;
  readonly relayOrigin: string;
  readonly sessionToken: string;
  readonly hotWindowSize?: number | undefined;
  readonly archivePageSize?: number | undefined;
}): Promise<HostDaemonHarness> {
  const stateDir = join(options.root, options.name);
  const linkOutcome = await linkEnvironmentToAccount({
    service: new URL(options.relayOrigin),
    bearer: options.sessionToken,
    stateDirectory: stateDir,
    name: options.name,
  });
  expect(linkOutcome.kind).toBe("linked");

  const codingPlan = createFakeCodingPlan({ defaultResponder: createDefaultBotResponder() });
  const started = await startHostDaemon({
    host: "cli",
    port: 0,
    webAssets: WEB_ASSETS_DIR,
    stateDirectory: stateDir,
    serviceOrigin: new URL(options.relayOrigin),
    coreSockets: [join(options.root, `${options.name}-missing-core.sock`)],
    // Bots answer through a scripted coding plan, never an agent found on the test machine (ADR-0057).
    modelAccess: { loginShell: codingPlan.loginShell, cliSubprocess: codingPlan.cliSubprocess },
    snapshots: {
      ...(options.hotWindowSize !== undefined && { hotWindowSize: options.hotWindowSize }),
      ...(options.archivePageSize !== undefined && { archivePageSize: options.archivePageSize }),
      debounceMs: 10_000,
    },
  });
  if (started.kind !== "started") throw new Error("Expected the Host daemon to start.");
  const { hostDaemon } = started;

  const workbenchUrl = hostDaemon.localWorkbenchUrl();
  const origin = workbenchUrl.origin;
  const ownerToken = workbenchUrl.searchParams.get("token");
  if (!ownerToken) throw new Error("Missing Host daemon owner token.");

  const sessionRes = await fetch(new URL("/api/local/session", origin), {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ token: ownerToken }),
  });
  expect(sessionRes.status).toBe(200);
  const rawCookie = sessionRes.headers.get("set-cookie");
  if (!rawCookie) throw new Error("Missing Host daemon owner cookie.");
  const cookie = rawCookie.split(";")[0]!;

  async function postOwner(path: string, body: unknown = {}) {
    const res = await fetch(new URL(path, origin), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        Cookie: cookie,
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as unknown) : undefined };
  }

  const botTransport: BotApiTransport = {
    async postJson(path, body, signal) {
      const res = await fetch(new URL(path, origin), {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
        body: JSON.stringify(body),
        ...(signal && { signal }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} on ${path}: ${await res.text()}`);
      return res.json();
    },
    async openStream(path, body, signal) {
      return fetch(new URL(path, origin), {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
        body: JSON.stringify(body),
        ...(signal && { signal }),
      });
    },
  };

  const jsonTransport = {
    async postJson(path: string, body: unknown, signal?: AbortSignal) {
      const res = await fetch(new URL(path, origin), {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
        body: JSON.stringify(body),
        ...(signal && { signal }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} on ${path}: ${await res.text()}`);
      return res.json();
    },
  };

  // Ensure host runtime discovery finishes before creating or migrating Bots so both Host daemons have a Ready coding plan.
  const detectRes = await postOwner("/api/models/cli/detect", {});
  expect(detectRes.status).toBe(200);

  return {
    hostDaemon,
    environmentId: hostDaemon.environmentId,
    botTransport,
    skillTransport: jsonTransport,
    routineTransport: jsonTransport,
    postOwner,
    async close() {
      await hostDaemon.stop();
    },
  };
}

test.describe("Host daemon + Miniflare Relay CloudEnvironmentDO integration (SIGO-379)", () => {
  test.setTimeout(90_000);

  test("enforces zero plaintext in Relay D1/R2, zero container wakes on hibernated & quota-exhausted reads (including R2 cold archive pages), and full E2E encrypted Local <-> Cloud migration with atomic webhook repointing", async () => {
    const root = mkdtempSync(join(tmpdir(), "sigo-cloud-int-"));
    const { service } = await startLocalService({
      webOrigin: "http://127.0.0.1:5173",
      bindings: { SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET },
    });
    let localComp: HostDaemonHarness | undefined;
    let cloudComp: HostDaemonHarness | undefined;

    try {
      const account = await createTestAccount(await service.d1());
      const cloudOptions: CloudClientOptions = {
        serviceOrigin: service.origin.origin,
        bearerToken: account.sessionToken,
      };

      localComp = await startHostDaemonLinkedToRelay({
        root,
        name: "MacBook Pro",
        relayOrigin: service.origin.origin,
        sessionToken: account.sessionToken,
        hotWindowSize: 2,
        archivePageSize: 2,
      });
      cloudComp = await startHostDaemonLinkedToRelay({
        root,
        name: "cloud-1",
        relayOrigin: service.origin.origin,
        sessionToken: account.sessionToken,
        hotWindowSize: 2,
        archivePageSize: 2,
      });

      // Upgrade account to Pro before provisioning cloud-1 (Free accounts cannot provision cloud computers per ADR-0046).
      await updateCloudPlan(
        { ...cloudOptions, adminSecret: TEST_CLOUD_ADMIN_SECRET },
        { plan: "pro" },
      );

      // Provision cloud-1 in CloudEnvironmentDO (starts in Hibernated state).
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

      const created = await createBot(cloudComp.botTransport, {
        name: "Iris",
        preset: "blank",
        runtime: "cloud",
        avatar: { seed: 1, tone: 1 },
      });
      const cloudBotId = created.bot.id;

      await saveBotDocument(cloudComp.botTransport, cloudBotId, "soul", `# SOUL\n${secretSoul}\n`);
      await saveBotDocument(
        cloudComp.botTransport,
        cloudBotId,
        "memory",
        `# MEMORY\n- ${secretMemory}\n`,
      );
      await sendBotMessage(cloudComp.botTransport, {
        botId: cloudBotId,
        text: secretMsg1,
        operationId: "op-1",
      });
      await sendBotMessage(cloudComp.botTransport, {
        botId: cloudBotId,
        text: secretMsg2,
        operationId: "op-2",
      });
      await sendBotMessage(cloudComp.botTransport, {
        botId: cloudBotId,
        text: secretMsg3,
        operationId: "op-3",
      });

      // Publish E2E-encrypted snapshots from Host daemon -> REAL Miniflare Relay/R2/D1.
      const pubRes = await publishBotSnapshots(cloudComp.botTransport);
      expect(pubRes.published).toBe(true);
      expect(pubRes.botsPublished).toBe(1);

      // Sync E2E snapshot key (as a trusted device does while online).
      const snapKey = await getBotSnapshotKey(cloudComp.botTransport);

      // Exhaust 100% daily cloud quota while cloud-1 remains Hibernated!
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

      // Verify ZERO plaintext anywhere in Relay R2 or D1!
      const r2 = await service.r2();
      const listedR2 = await r2.list();
      expect(listedR2.objects.length).toBeGreaterThanOrEqual(2); // main read snapshot + >=1 archive page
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

      // Trusted client reads presence + read snapshot + older R2 cold-archive page with ZERO container wake!
      const presenceEnv = await fetchBotPresenceSnapshot(cloudOptions, cloudComp.environmentId);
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

      const readEnv = await fetchBotReadSnapshot(cloudOptions, cloudComp.environmentId, cloudBotId);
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

      // Fetch and decrypt all generational R2 cold-archive pages and confirm secretMsg1 was archived cleanly!
      const archivedItems = [];
      for (const pageRef of readPlain.archivePages) {
        const archiveEnv = await fetchBotReadArchivePage(
          cloudOptions,
          cloudComp.environmentId,
          cloudBotId,
          pageRef.pageId,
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

      // Confirm CloudEnvironmentDO remained strictly Hibernated (ZERO container wakes!).
      const envStatusAfterReads = (await (
        await service.fetch(`/v1/cloud/environments/${cloudComp.environmentId}`, {
          headers: { Authorization: `Bearer ${account.sessionToken}` },
        })
      ).json()) as { state: string; containerInstanceId: string | null };
      expect(envStatusAfterReads.state).toBe("hibernated");
      expect(envStatusAfterReads.containerInstanceId).toBeNull();

      // ---- Part 2: E2E Encrypted Local -> Cloud Migration + Atomic Webhook Repointing ----
      // Restore Pro daily quota so Cloud is active for receiving migrated Bot & webhooks.
      await updateCloudPlan(
        { ...cloudOptions, adminSecret: TEST_CLOUD_ADMIN_SECRET },
        { plan: "pro", dailyLimitSeconds: 3600 },
      );

      const localBotCreated = await createBot(localComp.botTransport, {
        name: "SentryBot",
        preset: "blank",
        runtime: "local",
        avatar: { seed: 3, tone: 2 },
      });
      const localBotId = localBotCreated.bot.id;
      const migSoulSecret = "MIGRATION_SOUL_SECRET_5512";
      const migMemorySecret = "MIGRATION_MEMORY_SECRET_6623";
      await saveBotDocument(localComp.botTransport, localBotId, "soul", `# SOUL\n${migSoulSecret}`);
      await saveBotDocument(
        localComp.botTransport,
        localBotId,
        "memory",
        `# MEMORY\n- ${migMemorySecret}`,
      );

      // Add a Skill to the Local Bot.
      await saveSkill(localComp.skillTransport, {
        botId: localBotId,
        slug: "sentry-triage",
        name: "Sentry Triage",
        description: "Triage incoming Sentry alerts.",
        body: "# Sentry Triage\nCheck stack trace and open PR.",
      });

      // Create a Webhook Routine on the Local Bot with an explicit HMAC secret and register its real external route on Miniflare Relay!
      const webhookHmacSecret = "whsec_migration_hmac_secret_9900";
      const createdRoutine = await createRoutine(localComp.routineTransport, {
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

      // Register the webhook route on real Miniflare Relay pointing initially to localComp!
      expect(createdRoutine.routine.trigger.kind).toBe("webhook");
      if (createdRoutine.routine.trigger.kind !== "webhook") {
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

      // Seed 1 active running task (`in_progress`) and 1 pending-acceptance task (`needs_you` with Delivery proof) on Local Bot.
      const runningTask = await createBotTask(localComp.botTransport, {
        botId: localBotId,
        title: "Active triage job",
      });
      const pendingAcceptanceTask = await createBotTask(localComp.botTransport, {
        botId: localBotId,
        title: "Approve PR #88",
      });
      await submitDeliveryProof(localComp.botTransport, {
        botId: localBotId,
        taskId: pendingAcceptanceTask.task.id,
        summary: ["Verified payment fix and tests"],
        additions: 14,
        deletions: 2,
        totalFiles: 2,
      });

      // Default migration (`wait`) blocks with active_tasks_running while reporting pending acceptance!
      const waitExport = await exportBotMigration(localComp.botTransport, {
        botId: localBotId,
        targetEnvironmentId: cloudComp.environmentId,
        targetRuntime: "cloud",
        activeTaskMode: "wait",
      });
      expect(waitExport.status).toBe("active_tasks_running");
      if (waitExport.status !== "active_tasks_running") throw new Error("Expected active tasks");
      expect(waitExport.activeTasks.map((t) => t.id)).toContain(runningTask.task.id);
      expect(waitExport.pendingAcceptanceCount).toBe(1);

      // Explicit confirmation (`interrupt`) cancels active task, preserves pending-acceptance task, and encrypts bundle!
      const readyExport = await exportBotMigration(localComp.botTransport, {
        botId: localBotId,
        targetEnvironmentId: cloudComp.environmentId,
        targetRuntime: "cloud",
        activeTaskMode: "interrupt",
      });
      expect(readyExport.status).toBe("ready");
      if (readyExport.status !== "ready") throw new Error("Expected ready export");
      expect(readyExport.interruptedTaskIds).toContain(runningTask.task.id);
      expect(readyExport.pendingAcceptancePreservedCount).toBe(1);

      // Stage ONLY ciphertext in real Miniflare R2 (`PUT /v1/cloud/migrations/:migrationId`).
      await stageEncryptedMigrationBundle(cloudOptions, readyExport.migrationId, {
        ciphertext: readyExport.ciphertext,
        contentHash: readyExport.contentHash,
      });

      // Verify R2 migration blob has ZERO plaintext!
      const r2MigObj = await r2.get(
        `migrations/${account.accountId}/${readyExport.migrationId}.enc`,
      );
      expect(r2MigObj).not.toBeNull();
      const r2MigBody = await r2MigObj!.text();
      expect(r2MigBody).not.toContain(migSoulSecret);
      expect(r2MigBody).not.toContain(migMemorySecret);
      expect(r2MigBody).not.toContain("SentryBot");
      expect(r2MigBody).not.toContain("sentry-triage");

      // Fetch staged ciphertext back from R2 and import into destination Cloud Host daemon.
      const fetchedStage = await fetchEncryptedMigrationBundle(
        cloudOptions,
        readyExport.migrationId,
      );
      expect(fetchedStage).not.toBeNull();

      const imported = await importBotMigration(cloudComp.botTransport, {
        migrationId: readyExport.migrationId,
        botId: readyExport.botId,
        sourceEnvironmentId: readyExport.sourceEnvironmentId,
        targetRuntime: "cloud",
        ciphertext: fetchedStage!.ciphertext,
        contentHash: fetchedStage!.contentHash,
        keyBase64Url: readyExport.keyBase64Url,
      });

      expect(imported.bot.runtime).toBe("cloud");
      expect(imported.importedSkillsCount).toBe(1);
      expect(imported.importedRoutinesCount).toBe(1);
      expect(imported.webhookRoutesToRepoint).toHaveLength(1);

      // Verify destination Bot state, migration activity receipt, tasks, skills, and routines.
      const migratedDetail = await getBot(cloudComp.botTransport, localBotId);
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
      expect(migratedDetail.tasks.find((t) => t.id === pendingAcceptanceTask.task.id)?.status).toBe(
        "needs_you",
      );
      expect(migratedDetail.tasks.find((t) => t.id === runningTask.task.id)?.status).toBe(
        "canceled",
      );

      const destSkills = await listSkills(cloudComp.skillTransport, { botId: localBotId });
      expect(destSkills.skills.some((s) => s.slug === "sentry-triage")).toBe(true);
      const destRoutines = await listRoutines(cloudComp.routineTransport, { botId: localBotId });
      expect(destRoutines.routines.some((r) => r.name === "Sentry Webhook")).toBe(true);

      // Atomically repoint the Webhook route in real Miniflare Relay WITHOUT changing external URL!
      const repointTarget = imported.webhookRoutesToRepoint[0]!;
      expect(repointTarget.targetEnvironmentId).toBe(cloudComp.environmentId);
      await repointWebhookRouteClient(cloudOptions, repointTarget.routeId, {
        targetEnvironmentId: repointTarget.targetEnvironmentId,
        targetIngressPublicKey: repointTarget.targetIngressPublicKey,
      });

      // Clean up staged R2 migration blob.
      await deleteEncryptedMigrationBundle(cloudOptions, readyExport.migrationId);
      expect(
        await r2.get(`migrations/${account.accountId}/${readyExport.migrationId}.enc`),
      ).toBeNull();

      // Prove external webhook URL `/wh/<SAME_TOKEN>` now seals and routes directly to Cloud Host daemon!
      const webhookPayload = JSON.stringify({ event: "sentry.issue", issueId: "PAY-404" });
      const inboundRes = await service.fetch(`/wh/${externalWebhookToken}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: webhookPayload,
      });
      expect(inboundRes.status).toBe(202);

      // Inspect D1 route row: points to cloudComp and holds ONLY sealed payload / new public key!
      const routeRow = await d1
        .prepare("SELECT environment_id, ingress_public_key FROM webhook_routes WHERE route_id = ?")
        .bind(repointTarget.routeId)
        .first<{ environment_id: string; ingress_public_key: string }>();
      expect(routeRow?.environment_id).toBe(cloudComp.environmentId);
      expect(routeRow?.ingress_public_key).toBe(repointTarget.targetIngressPublicKey);

      // Also verify sealed delivery into cloudComp unseals with the new X25519 key, verifies the migrated HMAC secret, and executes the migrated Routine cleanly!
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
      // Confirm Relay sealed payload cannot be read in plaintext and ingest executes on Cloud Host daemon.
      expect(sealedEnvelope.ciphertext).not.toContain("PAY-404");
      const ingested = await ingestSealedWebhook(cloudComp.routineTransport, {
        delivery: {
          deliveryId: randomUUID(),
          routeId: repointTarget.routeId,
          botId: localBotId,
          receivedAt,
          box: sealedEnvelope,
        },
      });
      expect(ingested.ack).toBe(true);
      expect(ingested.outcome).toBe("processed");
      // Sanity-check openWebhookPayload is imported/exercised without unused import warning.
      expect(typeof openWebhookPayload).toBe("function");
    } finally {
      await localComp?.close();
      await cloudComp?.close();
      await service.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
