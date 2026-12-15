import { createHash, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createEnvironment, link } from "../../apps/server/test/environments.ts";
import { TEST_CLOUD_ADMIN_SECRET } from "../../apps/server/test/service.ts";
import {
  botPresenceSnapshotPlaintextSchema,
  BOT_CONVERSATION_PROTOCOL_VERSION,
  botReadArchivePagePlaintextSchema,
  botReadSnapshotPlaintextSchema,
  createDefaultBotGuardrails,
} from "../../contexts/bots/src/contract.ts";
import {
  botArchivePageAad,
  botPresenceSnapshotAad,
  botPresenceSnapshotPath,
  botReadArchivePagePath,
  botReadSnapshotAad,
  botReadSnapshotPath,
  CLOUD_ADMIN_SECRET_HEADER,
  encryptE2eJson,
  generateSnapshotKey,
  sha256Hex,
} from "../../contexts/cloud-environments/src/contract.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

async function setTheme(page: Page, theme: "dark" | "light") {
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate((next) => {
    localStorage.setItem("sigo.theme", next);
    document.documentElement.dataset.theme = next;
    document.documentElement.style.colorScheme = next;
  }, theme);
  await page.waitForTimeout(150);
}

async function expectDialogA11yInvariants(page: Page) {
  const dialog = page.locator('[data-slot="new-bot-dialog"]');
  await expect(dialog.getByRole("radiogroup", { name: "Runs on" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Change avatar" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Close" })).toBeVisible();
  const nestedCount = await dialog.locator("button a, a button, button button").count();
  expect(nestedCount).toBe(0);
}

function signEnvRequest(
  environment: ReturnType<typeof createEnvironment>,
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

test.describe("Cloud environment workbench, Plan and usage, zero-wake browsing, and Bot migration (SIGO-379)", () => {
  test.setTimeout(90_000);

  test("local-only users never see unsolicited cloud upgrade prompts", async ({ page }) => {
    const root = mkdtempSync("/tmp/sigo-cloud-local-only-");
    const core = await startCore(join(root, "core"), "cloud-local-only");
    let localEnv: LocalEnvironment | undefined;

    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      await localEnv.signIn(page);
      await page.goto(localEnv.href, { waitUntil: "domcontentloaded" });

      const sidebar = page.getByRole("complementary", { name: "Sidebar" });
      await expect(sidebar).toBeVisible();
      // Local-only users never see Pro/Trial badge or unsolicited upgrade CTAs.
      await expect(sidebar.locator('[data-slot="account-plan-badge"]')).toHaveCount(0);

      // Open Settings -> Plan and usage: shows local-free-forever reassurance with zero upgrade buttons.
      await page.goto(`${localEnv.href}?settings=plan`, { waitUntil: "domcontentloaded" });
      const nav = page.getByRole("navigation", { name: "Settings" });
      await expect(nav.getByRole("link", { name: "Plan and usage" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      const planPanel = page.locator('[data-slot="plan-and-usage"]');
      await expect(planPanel).toContainText("Local environments are free forever");
      await expect(planPanel.getByRole("button", { name: /Upgrade/i })).toHaveCount(0);
    } finally {
      await localEnv?.dispose();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("renders Plan and usage states, Spaces cloud status, DeskBotNew cloud auto-provision & lock, 80% notice, zero-wake offline/quota browsing, and Bot migration UI", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sigo-cloud-workbench-");
    const core = await startCore(join(root, "core"), "cloud-workbench");
    let localEnv: LocalEnvironment | undefined;
    let serviceDispose: (() => Promise<void>) | undefined;
    const reviewOut = process.env["SIGO_DESIGN_REVIEW_OUT"];
    if (reviewOut) mkdirSync(reviewOut, { recursive: true });

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: "dark",
    });
    const page = await context.newPage();

    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      const { service } = await startLocalService({
        webOrigin: localEnv.origin,
        bindings: { SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET },
      });
      serviceDispose = () => service.dispose();

      const account = await createTestAccount(await service.d1());
      const authHeaders = {
        Authorization: `Bearer ${account.sessionToken}`,
        "Content-Type": "application/json",
      };

      // Provision a real Cloud environment in Miniflare Relay (Hibernated) and an offline local computer!
      // First verify Free accounts (default per ADR-0046) cannot provision a cloud computer and non-admin PUT fails closed (403).
      const cloudEnv = createEnvironment();
      expect((await link(service, account, cloudEnv, "cloud-1")).status).toBe(200);
      const freeProvisionRes = await service.fetch("/v1/cloud/environments", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ environmentId: cloudEnv.id, name: "cloud-1" }),
      });
      expect(freeProvisionRes.status).toBe(402);
      const unauthPlanRes = await service.fetch("/v1/cloud/plan", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({ plan: "pro" }),
      });
      expect(unauthPlanRes.status).toBe(403);
      const adminPlanRes = await service.fetch("/v1/cloud/plan", {
        method: "PUT",
        headers: {
          ...authHeaders,
          [CLOUD_ADMIN_SECRET_HEADER]: TEST_CLOUD_ADMIN_SECRET,
        },
        body: JSON.stringify({ plan: "pro" }),
      });
      expect(adminPlanRes.status).toBe(200);

      const createCloudRes = await service.fetch("/v1/cloud/environments", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ environmentId: cloudEnv.id, name: "cloud-1" }),
      });
      expect(createCloudRes.status).toBe(201);

      const offlineLocalEnv = createEnvironment();
      expect((await link(service, account, offlineLocalEnv, "MacBook Pro")).status).toBe(200);

      // Seed E2E-encrypted BotPresenceSnapshot + EncryptedBotReadSnapshot + generational R2 archive page
      // for BOTH cloud-1 (hibernated) AND MacBook Pro (offline local) so we verify ZERO-WAKE browser decryption!
      const cloudSnapKey = generateSnapshotKey();
      const offlineSnapKey = generateSnapshotKey();
      const cloudBotId = "bot_cloud_iris";
      const offlineBotId = "bot_offline_nova";
      const now = Date.now();

      // Cloud Bot snapshot + archive page
      const cloudBotSummary = {
        id: cloudBotId,
        environmentId: cloudEnv.id,
        name: "Iris",
        preset: "issue-to-pr" as const,
        avatar: { seed: 1, tone: 1 as const },
        responsibility: "Triage checkout issues and open tested PRs",
        runtime: "cloud" as const,
        agentDriver: "claude-code" as const,
        status: "active" as const,
        autonomyLevel: "routine_questions" as const,
        guardrails: createDefaultBotGuardrails(),
        createdAt: now - 3600_000,
        updatedAt: now - 60_000,
        lastActivityAt: now - 60_000,
        lastMessageSeq: 3,
        readSeq: 3,
        unread: false,
        lastMessagePreview: "PR #42 ready for review.",
        inProgressCount: 1,
        needsYouCount: 1,
        pausedAt: null,
        soulUpdatedAt: now - 300_000,
        soulUpdatedBy: "user" as const,
        memoryUpdatedAt: now - 100_000,
        memoryUpdatedBy: "bot" as const,
        memoryNoteCount: 2,
      };
      const cloudPresencePayload = botPresenceSnapshotPlaintextSchema.parse({
        version: 1,
        environmentId: cloudEnv.id,
        environmentName: "cloud-1",
        updatedAt: now,
        bots: [cloudBotSummary],
      });
      const cloudPresenceCipher = await encryptE2eJson({
        keyBase64Url: cloudSnapKey.keyBase64Url,
        aad: botPresenceSnapshotAad(cloudEnv.id, 1),
        payload: cloudPresencePayload,
      });
      const cloudPresencePath = botPresenceSnapshotPath(cloudEnv.id);
      const cloudPresenceBody = JSON.stringify({
        snapshotSeq: 1,
        keyId: cloudSnapKey.keyId,
        ciphertext: cloudPresenceCipher,
        updatedAt: now,
      });
      expect(
        (
          await service.fetch(cloudPresencePath, {
            method: "PUT",
            headers: {
              Authorization: signEnvRequest(cloudEnv, "PUT", cloudPresencePath, cloudPresenceBody),
              "Content-Type": "application/json",
            },
            body: cloudPresenceBody,
          })
        ).status,
      ).toBe(200);

      // Generational R2 cold-archive page for Iris
      const archivePageId = "page-1-1";
      const archivePagePayload = botReadArchivePagePlaintextSchema.parse({
        version: BOT_CONVERSATION_PROTOCOL_VERSION,
        environmentId: cloudEnv.id,
        botId: cloudBotId,
        pageId: archivePageId,
        fromSeq: 1,
        toSeq: 1,
        items: [
          {
            kind: "user_message",
            id: "msg-arch-1",
            botId: cloudBotId,
            turnId: "turn-arch-1",
            seq: 1,
            text: "Earlier cold-archive prompt decrypted with zero container wake.",
            createdAt: now - 1800_000,
          },
        ],
      });
      const archivePageCipher = await encryptE2eJson({
        keyBase64Url: cloudSnapKey.keyBase64Url,
        aad: botArchivePageAad(cloudEnv.id, cloudBotId, archivePageId),
        payload: archivePagePayload,
      });
      const archivePageHash = await sha256Hex(archivePageCipher);
      const archivePagePath = botReadArchivePagePath(cloudEnv.id, cloudBotId, archivePageId);
      const archivePageBody = JSON.stringify({
        contentHash: archivePageHash,
        ciphertext: archivePageCipher,
        updatedAt: now,
      });
      expect(
        (
          await service.fetch(archivePagePath, {
            method: "PUT",
            headers: {
              Authorization: signEnvRequest(cloudEnv, "PUT", archivePagePath, archivePageBody),
              "Content-Type": "application/json",
            },
            body: archivePageBody,
          })
        ).status,
      ).toBe(200);

      const cloudReadPayload = botReadSnapshotPlaintextSchema.parse({
        version: BOT_CONVERSATION_PROTOCOL_VERSION,
        environmentId: cloudEnv.id,
        environmentName: "cloud-1",
        updatedAt: now,
        bot: cloudBotSummary,
        items: [
          {
            kind: "user_message",
            id: "msg-hot-2",
            botId: cloudBotId,
            turnId: "turn-cloud-1",
            seq: 2,
            text: "Fix Safari pay button clicks.",
            createdAt: now - 120_000,
          },
          {
            kind: "assistant_message",
            id: "msg-hot-3",
            botId: cloudBotId,
            seq: 3,
            turnId: "turn-cloud-1",
            parts: [
              {
                id: "reply",
                kind: "text",
                text: "Fixed pointerup handling on checkout and opened PR #42.",
              },
            ],
            createdAt: now - 60_000,
          },
        ],
        archivePages: [
          {
            pageId: archivePageId,
            fromSeq: 1,
            toSeq: 1,
            itemCount: 1,
            contentHash: archivePageHash,
          },
        ],
        documents: [
          {
            kind: "soul",
            fileName: "SOUL.md",
            content: "# SOUL\nKeep checkout reliable.",
            updatedAt: now - 300_000,
            updatedBy: "user",
          },
          {
            kind: "memory",
            fileName: "MEMORY.md",
            content: "# MEMORY\n- Safari requires pointerup.",
            updatedAt: now - 100_000,
            updatedBy: "bot",
          },
        ],
        tasks: [
          {
            id: "task-41",
            botId: cloudBotId,
            number: 41,
            title: "Safari pay button unresponsive to clicks",
            source: "conversation",
            status: "needs_you",
            acceptanceCriteria: [
              { id: "c1", text: "Pay button works on Safari", status: "pending" },
            ],
            attemptCount: 1,
            retryCount: 0,
            maxRetries: 2,
            read: false,
            createdAt: now - 300_000,
            updatedAt: now - 60_000,
          },
        ],
        decisionCards: [],
        delegatedAnswers: [],
        proofs: [],
      });
      const cloudReadCipher = await encryptE2eJson({
        keyBase64Url: cloudSnapKey.keyBase64Url,
        aad: botReadSnapshotAad(cloudEnv.id, cloudBotId, 1),
        payload: cloudReadPayload,
      });
      const cloudReadPath = botReadSnapshotPath(cloudEnv.id, cloudBotId);
      const cloudReadBody = JSON.stringify({
        snapshotSeq: 1,
        keyId: cloudSnapKey.keyId,
        contentHash: await sha256Hex(cloudReadCipher),
        ciphertext: cloudReadCipher,
        updatedAt: now,
      });
      expect(
        (
          await service.fetch(cloudReadPath, {
            method: "PUT",
            headers: {
              Authorization: signEnvRequest(cloudEnv, "PUT", cloudReadPath, cloudReadBody),
              "Content-Type": "application/json",
            },
            body: cloudReadBody,
          })
        ).status,
      ).toBe(200);

      // Offline local Bot snapshot (`MacBook Pro`, offline)
      const offlineBotSummary = {
        ...cloudBotSummary,
        id: offlineBotId,
        environmentId: offlineLocalEnv.id,
        name: "Nova",
        avatar: { seed: 2, tone: 2 as const },
        runtime: "local" as const,
        needsYouCount: 0,
        inProgressCount: 0,
        lastActivityAt: now - 180_000,
        lastMessagePreview: "Waiting for MacBook Pro to come back online.",
      };
      const offlinePresencePayload = botPresenceSnapshotPlaintextSchema.parse({
        version: 1,
        environmentId: offlineLocalEnv.id,
        environmentName: "MacBook Pro",
        updatedAt: now,
        bots: [offlineBotSummary],
      });
      const offlinePresenceCipher = await encryptE2eJson({
        keyBase64Url: offlineSnapKey.keyBase64Url,
        aad: botPresenceSnapshotAad(offlineLocalEnv.id, 1),
        payload: offlinePresencePayload,
      });
      const offlinePresencePath = botPresenceSnapshotPath(offlineLocalEnv.id);
      const offlinePresenceBody = JSON.stringify({
        snapshotSeq: 1,
        keyId: offlineSnapKey.keyId,
        ciphertext: offlinePresenceCipher,
        updatedAt: now,
      });
      expect(
        (
          await service.fetch(offlinePresencePath, {
            method: "PUT",
            headers: {
              Authorization: signEnvRequest(
                offlineLocalEnv,
                "PUT",
                offlinePresencePath,
                offlinePresenceBody,
              ),
              "Content-Type": "application/json",
            },
            body: offlinePresenceBody,
          })
        ).status,
      ).toBe(200);

      const offlineReadPayload = botReadSnapshotPlaintextSchema.parse({
        version: BOT_CONVERSATION_PROTOCOL_VERSION,
        environmentId: offlineLocalEnv.id,
        environmentName: "MacBook Pro",
        updatedAt: now,
        bot: offlineBotSummary,
        items: [
          {
            kind: "assistant_message",
            id: "msg-off-1",
            botId: offlineBotId,
            seq: 1,
            turnId: "turn-off-1",
            parts: [
              {
                id: "reply",
                kind: "text",
                text: "Offline local Bot conversation remains readable without MacBook Pro online.",
              },
            ],
            createdAt: now - 180_000,
          },
        ],
        archivePages: [],
        documents: [],
        tasks: [],
        decisionCards: [],
        delegatedAnswers: [],
        proofs: [],
      });
      const offlineReadCipher = await encryptE2eJson({
        keyBase64Url: offlineSnapKey.keyBase64Url,
        aad: botReadSnapshotAad(offlineLocalEnv.id, offlineBotId, 1),
        payload: offlineReadPayload,
      });
      const offlineReadPath = botReadSnapshotPath(offlineLocalEnv.id, offlineBotId);
      const offlineReadBody = JSON.stringify({
        snapshotSeq: 1,
        keyId: offlineSnapKey.keyId,
        contentHash: await sha256Hex(offlineReadCipher),
        ciphertext: offlineReadCipher,
        updatedAt: now,
      });
      expect(
        (
          await service.fetch(offlineReadPath, {
            method: "PUT",
            headers: {
              Authorization: signEnvRequest(
                offlineLocalEnv,
                "PUT",
                offlineReadPath,
                offlineReadBody,
              ),
              "Content-Type": "application/json",
            },
            body: offlineReadBody,
          })
        ).status,
      ).toBe(200);

      // Sign in the local workbench page & seed cached snapshot keys on this trusted browser device!
      await localEnv.signIn(page);
      await signInAs(page, service, account.sessionToken);
      await page.addInitScript(
        ([k1, v1, k2, v2]) => {
          localStorage.setItem(k1, v1);
          localStorage.setItem(k2, v2);
        },
        [
          `sigo:snapshot-key-v2:${encodeURIComponent(service.origin.origin)}:${encodeURIComponent(cloudEnv.id)}`,
          cloudSnapKey.keyBase64Url,
          `sigo:snapshot-key-v2:${encodeURIComponent(service.origin.origin)}:${encodeURIComponent(offlineLocalEnv.id)}`,
          offlineSnapKey.keyBase64Url,
        ] as const,
      );

      // Record 0.4 hours (1440s) of today's 1h Pro daily quota.
      await service.fetch(`/v1/cloud/environments/${cloudEnv.id}/heartbeat`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ runtimeSecondsDelta: 1440, settlementId: "settle-pro-04" }),
      });

      const workbenchHref = `${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}`;
      await page.goto(workbenchHref, { waitUntil: "domcontentloaded" });

      // 1. Verify sidebar footer shows no account or plan badge + Spaces Cloud group (`Hibernated`), while Settings account card shows Pro!
      const sidebar = page.getByRole("complementary", { name: "Sidebar" });
      await expect(sidebar.locator('[data-slot="account-plan-badge"]')).toHaveCount(0);
      await sidebar.getByRole("link", { name: /^Settings/ }).click();
      await expect(
        page.locator('[data-slot="settings-account-card"] [data-slot="account-plan-badge"]'),
      ).toHaveText("Pro");
      await page.getByRole("button", { name: "Close settings" }).click();
      const cloudSpacesGroup = sidebar.locator('[data-slot="computer-spaces"][data-cloud="true"]');
      await expect(cloudSpacesGroup).toBeVisible();
      await expect(cloudSpacesGroup.locator('[data-slot="cloud-env-status"]')).toHaveText(
        "Hibernated",
      );

      // 2. Verify zero-wake presence rows for BOTH Hibernated Cloud Bot ("Iris") and Offline Local Bot ("Nova")!
      await expect(
        sidebar.locator(`[data-slot="bot-row"][data-bot-id="${cloudBotId}"]`),
      ).toBeVisible();
      const novaRow = sidebar.locator(`[data-slot="bot-row"][data-bot-id="${offlineBotId}"]`);
      await expect(novaRow).toBeVisible();
      await expect(novaRow).toHaveAttribute("title", /MacBook Pro offline/);

      // 2b. Verify DeskBotNew dialog card states on Pro (local online + local offline) and Free (Not on Free + Upgrade to Pro).
      await sidebar.locator('[data-slot="bots-add-button"]').click();
      const proDialog = page.locator('[data-slot="new-bot-dialog"]');
      await expect(proDialog).toBeVisible();
      await expect(proDialog).not.toContainText(
        /Cloud environment|Free trial|this month|free forever/i,
      );
      await expect(proDialog.getByRole("radio", { name: /Local/ })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(proDialog.getByRole("radio", { name: /Cloud computer/ })).toBeEnabled();
      await expect(proDialog).toContainText("Keeps working while the computer sleeps · 1 h a day");
      await expect(proDialog.locator('[data-slot="bot-runtime-cloud-quota"]')).toHaveText(
        "Pro · 36 min left today",
      );
      await expectDialogA11yInvariants(page);

      // Capture DeskBotNew env=local (desktop & web) in dark and light themes.
      for (const theme of ["dark", "light"] as const) {
        await setTheme(page, theme);
        await recordDesignShot(page, {
          board: "DeskBotNew",
          state: { platform: "desktop", step: "dialog", env: "local" },
          theme,
        });
        await recordDesignShot(page, {
          board: "DeskBotNew",
          state: { platform: "web", step: "dialog", env: "local" },
          theme,
        });
        if (reviewOut) {
          await page.screenshot({
            path: join(reviewOut, `DeskBotNew__dialog-local.${theme}.png`),
          });
        }
      }
      await setTheme(page, "dark");
      await proDialog.getByRole("button", { name: "Close" }).click();
      await expect(proDialog).toBeHidden();

      // Filter Spaces to offline "MacBook Pro" -> New Bot defaults to Cloud computer (DeskBotNew env=cloudTrial).
      await sidebar.locator('[data-slot="computer-filter"]').click();
      await page.getByRole("menuitemradio", { name: "MacBook Pro" }).click();
      await sidebar.locator('[data-slot="bots-add-button"]').click();
      const offlineProDialog = page.locator('[data-slot="new-bot-dialog"]');
      await expect(offlineProDialog).toBeVisible();
      await expect(offlineProDialog.getByRole("radio", { name: /Cloud computer/ })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(offlineProDialog.locator('[data-slot="bot-runtime-local-note"]')).toContainText(
        "MacBook Pro offline",
      );
      for (const theme of ["dark", "light"] as const) {
        await setTheme(page, theme);
        await recordDesignShot(page, {
          board: "DeskBotNew",
          state: { platform: "desktop", step: "dialog", env: "cloudTrial" },
          theme,
        });
        if (reviewOut) {
          await page.screenshot({
            path: join(reviewOut, `DeskBotNew__dialog-cloudTrial.${theme}.png`),
          });
        }
      }
      await setTheme(page, "dark");
      await offlineProDialog.getByRole("button", { name: "Close" }).click();
      await expect(offlineProDialog).toBeHidden();
      await sidebar.locator('[data-slot="computer-filter"]').click();
      await page.getByRole("menuitemradio", { name: "All computers" }).click();

      // Switch account to Free temporarily -> verify New Bot Cloud computer card locks with "Not on Free" + "Upgrade to Pro".
      const freePlanRes = await service.fetch("/v1/cloud/plan", {
        method: "PUT",
        headers: {
          ...authHeaders,
          [CLOUD_ADMIN_SECRET_HEADER]: TEST_CLOUD_ADMIN_SECRET,
        },
        body: JSON.stringify({ plan: "free" }),
      });
      expect(freePlanRes.status).toBe(200);
      await page.reload({ waitUntil: "domcontentloaded" });
      await sidebar.locator('[data-slot="bots-add-button"]').click();
      const freeDialog = page.locator('[data-slot="new-bot-dialog"]');
      await expect(freeDialog).toBeVisible();
      await expect(freeDialog.locator('[data-slot="bot-runtime-cloud-option"]')).toBeDisabled();
      await expect(freeDialog.locator('[data-slot="bot-runtime-cloud-option"]')).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      await expect(freeDialog.locator('[data-slot="bot-runtime-cloud-quota"]')).toHaveText(
        "Not on Free",
      );
      await expect(freeDialog.locator('[data-slot="new-bot-upgrade-link"]')).toHaveText(
        "Upgrade to Pro",
      );
      await expectDialogA11yInvariants(page);
      for (const theme of ["dark", "light"] as const) {
        await setTheme(page, theme);
        await recordDesignShot(page, {
          board: "DeskBotNew",
          state: { platform: "desktop", step: "dialog", env: "cloudExhausted" },
          theme,
        });
        if (reviewOut) {
          await page.screenshot({
            path: join(reviewOut, `DeskBotNew__dialog-cloudExhausted.${theme}.png`),
          });
        }
      }
      await setTheme(page, "dark");
      // Clicking "Upgrade to Pro" closes New Bot dialog and navigates to Settings -> Plan and usage.
      await freeDialog.locator('[data-slot="new-bot-upgrade-link"]').click();
      await expect(freeDialog).toBeHidden();
      await expect(page.locator('[data-slot="plan-and-usage"]')).toHaveAttribute(
        "data-plan-state",
        "free",
      );
      await page.getByRole("button", { name: "Close settings" }).click();

      // Restore Pro plan to continue the daily quota progression checks.
      const restoreProRes = await service.fetch("/v1/cloud/plan", {
        method: "PUT",
        headers: {
          ...authHeaders,
          [CLOUD_ADMIN_SECRET_HEADER]: TEST_CLOUD_ADMIN_SECRET,
        },
        body: JSON.stringify({ plan: "pro" }),
      });
      expect(restoreProRes.status).toBe(200);
      await page.reload({ waitUntil: "domcontentloaded" });

      // 3. Open Settings -> `Plan and usage` (`pro` daily state)!
      await sidebar.getByRole("link", { name: /^Settings/ }).click();
      await page
        .getByRole("navigation", { name: "Settings" })
        .getByRole("link", { name: "Plan and usage" })
        .click();
      const planPanel = page.locator('[data-slot="plan-and-usage"]');
      await expect(planPanel).toHaveAttribute("data-plan-state", "pro");
      await expect(planPanel).toContainText("Local environments are free forever");
      await expect(planPanel).toContainText("Cloud computer today");
      await expect(planPanel.locator('[data-slot="plan-used-hours"]')).toHaveText("0.4 hours");
      await expect(planPanel).not.toContainText(/free trial|this month|buy more hours/i);

      async function recordUsageSeconds(totalSeconds: number, prefix: string) {
        let remaining = totalSeconds;
        let idx = 0;
        while (remaining > 0) {
          const chunk = Math.min(86_400, remaining);
          const res = await service.fetch(`/v1/cloud/environments/${cloudEnv.id}/heartbeat`, {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({
              runtimeSecondsDelta: chunk,
              settlementId: `${prefix}-${idx++}`,
            }),
          });
          expect(res.status).toBe(200);
          remaining -= chunk;
        }
      }

      // 4. Record additional 1476s (total 2916s = 81% of 3600s Pro daily quota) so 80% warning triggers cleanly!
      await recordUsageSeconds(1476, "settle-pro-81pct");
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(planPanel.locator('[data-slot="plan-used-hours"]')).toHaveText("0.8 hours");
      if (reviewOut) {
        await page.screenshot({ path: join(reviewOut, "DeskPlanUsage--pro.png") });
      }

      // Close settings, confirm sidebar stays free of plan badge, open Iris (Hibernated Cloud Bot -> ZERO WAKE!), verify 80% notice in Bot Home + Load earlier messages!
      await page.getByRole("button", { name: "Close settings" }).click();
      await expect(sidebar.locator('[data-slot="account-plan-badge"]')).toHaveCount(0);
      await sidebar.locator(`[data-slot="bot-row"][data-bot-id="${cloudBotId}"]`).click();
      await expect(
        page.getByText("Fixed pointerup handling on checkout and opened PR #42."),
      ).toBeVisible();

      // Click "Load earlier messages" -> decrypts generational R2 cold-archive page with ZERO container wake!
      await page.locator('[data-slot="bot-load-earlier-button"]').click();
      await expect(
        page.getByText("Earlier cold-archive prompt decrypted with zero container wake."),
      ).toBeVisible();

      // Open Bot Home -> verify 80% daily notice (`19% cloud time left today`)!
      await page.locator('[data-slot="bot-header-capsule"]').click();
      await expect(page.locator('[data-slot="bot-home-quota-notice"]')).toContainText(
        "% cloud time left today",
      );

      // Confirm CloudEnvironmentDO NEVER woke!
      const statusAfterBrowse = (await (
        await service.fetch(`/v1/cloud/environments/${cloudEnv.id}`, {
          headers: { Authorization: `Bearer ${account.sessionToken}` },
        })
      ).json()) as { state: string };
      expect(statusAfterBrowse.state).toBe("hibernated");

      // 5. Open Nova (Offline Local Bot -> ZERO WAKE!) -> verify offline strip + Move to cloud button!
      await sidebar.locator(`[data-slot="bot-row"][data-bot-id="${offlineBotId}"]`).click();
      await expect(
        page.getByText(
          "Offline local Bot conversation remains readable without MacBook Pro online.",
        ),
      ).toBeVisible();
      const offlineStrip = page.locator('[data-slot="bot-offline-strip"]');
      await expect(offlineStrip).toBeVisible();
      await expect(offlineStrip).toContainText("MacBook Pro offline");
      await expect(offlineStrip.locator('[data-slot="bot-move-to-cloud-button"]')).toBeVisible();
      if (reviewOut) {
        await page.screenshot({ path: join(reviewOut, "DeskBotChat--env-localOffline.png") });
      }

      // 6. Exhaust 100% daily cloud quota (add 720s -> >= 3600s) -> verify Plan & Usage (`quotaExhausted`), Bot Quota Lock Card, and NewBotDialog lock!
      await recordUsageSeconds(720, "settle-pro-100pct");

      // Check DeskPlanUsage quotaExhausted screenshot
      await page.goto(
        `${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}&settings=plan`,
        {
          waitUntil: "domcontentloaded",
        },
      );
      await expect(page.locator('[data-slot="plan-and-usage"]')).toHaveAttribute(
        "data-plan-state",
        "quotaExhausted",
      );
      await expect(page.locator('[data-slot="plan-and-usage"]')).toContainText("Used up today");
      await expect(page.locator('[data-slot="plan-exhausted-note"]')).toBeVisible();
      if (reviewOut) {
        await page.screenshot({ path: join(reviewOut, "DeskPlanUsage--quotaExhausted.png") });
      }

      // Close settings -> open Iris -> verify 100% daily quota lock card replaces composer while history remains viewable!
      await page.getByRole("button", { name: "Close settings" }).click();
      await sidebar.locator(`[data-slot="bot-row"][data-bot-id="${cloudBotId}"]`).click();
      await expect(
        page.getByText("Fixed pointerup handling on checkout and opened PR #42."),
      ).toBeVisible();
      const lockCard = page.locator('[data-slot="bot-quota-lock-card"]');
      await expect(lockCard).toBeVisible();
      await expect(lockCard).toContainText("Today's cloud computer time is used up; Iris paused");
      await expect(lockCard.locator('[data-slot="bot-move-to-local-button"]')).toBeVisible();
      await expect(lockCard.locator('[data-slot="bot-view-plans-button"]')).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Message Iris" })).toHaveCount(0);
      if (reviewOut) {
        await page.screenshot({ path: join(reviewOut, "DeskBotChat--env-quotaExhausted.png") });
      }

      // Clicking "Move back to local" opens the Bot migration dialog!
      await lockCard.locator('[data-slot="bot-move-to-local-button"]').click();
      await expect(page.locator('[data-slot="bot-migration-dialog"]')).toBeVisible();
      await page
        .locator('[data-slot="bot-migration-dialog"]')
        .getByRole("button", { name: "Cancel" })
        .click();

      // Open New Bot dialog while Pro daily cloud quota is exhausted -> verify Cloud option locked + "Upgrade to Max" link!
      await sidebar.locator('[data-slot="bots-add-button"]').click();
      const newBotDialog = page.locator('[data-slot="new-bot-dialog"]');
      await expect(newBotDialog).toBeVisible();
      await expect(newBotDialog.locator('[data-slot="bot-runtime-cloud-option"]')).toBeDisabled();
      await expect(newBotDialog.locator('[data-slot="bot-runtime-cloud-quota"]')).toHaveText(
        "Today's cloud time used up",
      );
      await expect(newBotDialog.locator('[data-slot="new-bot-upgrade-link"]')).toHaveText(
        "Upgrade to Max",
      );
      await expectDialogA11yInvariants(page);

      // 7. Upgrade to Max (4h/day) -> badge updates to Max and daily quota unlocks immediately!
      const maxPlanRes = await service.fetch("/v1/cloud/plan", {
        method: "PUT",
        headers: {
          ...authHeaders,
          [CLOUD_ADMIN_SECRET_HEADER]: TEST_CLOUD_ADMIN_SECRET,
        },
        body: JSON.stringify({ plan: "max" }),
      });
      expect(maxPlanRes.status).toBe(200);
      await page.goto(
        `${localEnv.href}?service=${encodeURIComponent(service.origin.origin)}&settings=plan`,
        { waitUntil: "domcontentloaded" },
      );
      await expect(page.locator('[data-slot="plan-and-usage"]')).toHaveAttribute(
        "data-plan-state",
        "max",
      );
      await expect(page.locator('[data-slot="plan-and-usage"]')).toContainText("of 4 hours");
      await expect(
        page.locator('[data-slot="settings-account-card"] [data-slot="account-plan-badge"]'),
      ).toHaveText("Max");
      await page.getByRole("button", { name: "Close settings" }).click();
      await expect(sidebar.locator('[data-slot="account-plan-badge"]')).toHaveCount(0);
    } finally {
      await context.close();
      await localEnv?.dispose();
      await serviceDispose?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
