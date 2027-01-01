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
import { startAccountSite } from "./account-fixture.ts";
import { openBotHome } from "./bot-home.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { openSettings } from "./web-shell-page.ts";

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
  await expect(dialog.getByRole("button", { name: /^Computer: / })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Change avatar" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeVisible();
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

  test("local-only users never see unsolicited cloud upgrade prompts", async ({
    browser,
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-cloud-local-only-");
    const core = await startCore(join(root, "core"), "cloud-local-only");
    let localEnv: BrowserBotEnvironment | undefined;

    try {
      localEnv = await startBrowserBotEnvironment({ browser, root, coreSocket: core.socketPath });
      await localEnv.signIn(page);
      await page.goto(localEnv.href, { waitUntil: "domcontentloaded" });

      const sidebar = page.getByRole("complementary", { name: "Sidebar" });
      await expect(sidebar).toBeVisible();
      // Local-only users never see Pro/Trial badge or unsolicited upgrade CTAs.
      await expect(sidebar.locator('[data-slot="account-plan-badge"]')).toHaveCount(0);

      // Plan options are available when the user opens Plan and usage.
      await page.goto(localEnv.settingsHref("plan"), { waitUntil: "domcontentloaded" });
      const nav = page.getByRole("navigation", { name: "Settings" });
      await expect(nav.getByRole("link", { name: "Plan and usage" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      const planPanel = page.locator('[data-slot="plan-and-usage"]');
      await expect(planPanel).toHaveAttribute("data-plan-state", "free");
      await expect(planPanel.getByRole("button", { name: "Compare plans" })).toBeVisible();
    } finally {
      await localEnv?.dispose();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("renders Plan and usage states, DeskBotNew cloud auto-provision & lock, 80% notice, zero-wake offline/quota browsing, and Bot migration UI", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sigo-cloud-workbench-");
    const core = await startCore(join(root, "core"), "cloud-workbench");
    let linked: LinkedEnvironment | undefined;
    const reviewOut = process.env["SIGO_DESIGN_REVIEW_OUT"];
    if (reviewOut) mkdirSync(reviewOut, { recursive: true });

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: "dark",
    });
    const page = await context.newPage();

    try {
      const site = await startAccountSite({
        bindings: { SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET },
      });
      const { service } = site;
      const account = await createTestAccount(await service.d1());
      linked = await startLinkedEnvironment({
        browser,
        root,
        coreSocket: core.socketPath,
        account: { site, owner: account },
      });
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
        ownerConversationId: cloudBotId,
        ownerConversationScope: "main" as const,
        environmentId: cloudEnv.id,
        name: "Iris",
        preset: "issue-to-pr" as const,
        avatar: { seed: 1, tone: 1 as const },
        responsibility: "Triage checkout issues and open tested PRs",
        runtime: "cloud" as const,
        agentDriver: "claude-code" as const,
        status: "active" as const,
        autonomyLevel: "answer_for_me" as const,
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
            source: { kind: "trusted_device" as const },
            id: "msg-arch-1",
            botId: cloudBotId,
            conversationId: cloudBotId,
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
            source: { kind: "trusted_device" as const },
            id: "msg-hot-2",
            botId: cloudBotId,
            conversationId: cloudBotId,
            turnId: "turn-cloud-1",
            seq: 2,
            text: "Fix Safari pay button clicks.",
            createdAt: now - 120_000,
          },
          {
            kind: "assistant_message",
            id: "msg-hot-3",
            botId: cloudBotId,
            conversationId: cloudBotId,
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
            undoableChanges: [],
            undoneChanges: [],
          },
          {
            kind: "memory",
            fileName: "MEMORY.md",
            content: "# MEMORY\n- Safari requires pointerup.",
            updatedAt: now - 100_000,
            updatedBy: "bot",
            undoableChanges: [],
            undoneChanges: [],
          },
        ],
        decisionCards: [],
        sideConversations: [],
        routineConversations: [],
        outsideConversations: [],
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
        ownerConversationId: offlineBotId,
        ownerConversationScope: "main" as const,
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
            conversationId: offlineBotId,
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
        decisionCards: [],
        sideConversations: [],
        routineConversations: [],
        outsideConversations: [],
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

      // Sign in the browser page & seed cached snapshot keys on this trusted browser device!
      await linked.signIn(page);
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

      const workbenchHref = linked.remoteHref;
      const offlineComputerUrl = new URL(`/computers/${offlineLocalEnv.id}`, linked.site.webOrigin);
      offlineComputerUrl.searchParams.set("service", service.origin.origin);
      const planSettingsHref = (() => {
        const url = new URL(workbenchHref);
        url.searchParams.set("settings", "plan");
        return url.href;
      })();
      await page.goto(workbenchHref, { waitUntil: "domcontentloaded" });

      // 1. Verify sidebar footer shows no account or plan badge, while Settings account card shows Pro!
      const sidebar = page.getByRole("complementary", { name: "Sidebar" });
      await expect(sidebar.locator('[data-slot="account-plan-badge"]')).toHaveCount(0);
      await openSettings(page);
      await expect(
        page.locator('[data-slot="settings-account-card"] [data-slot="account-plan-badge"]'),
      ).toHaveText("Pro");
      await page.getByRole("button", { name: "Close settings" }).click();

      // 2. Verify zero-wake presence rows for BOTH Hibernated Cloud Bot ("Iris") and Offline Local Bot ("Nova")!
      await expect(
        sidebar.locator(`[data-slot="bot-row"][data-bot-id="${cloudBotId}"]`),
      ).toBeVisible();
      const novaRow = sidebar.locator(`[data-slot="bot-row"][data-bot-id="${offlineBotId}"]`);
      await expect(novaRow).toBeVisible();
      await expect(novaRow).toHaveAttribute("title", /MacBook Pro offline/);

      // 2b. Verify the Computer row of New Bot on Pro (local online + local offline) and Free (Not on Free + Upgrade to Pro).
      await sidebar.locator('[data-slot="bots-add-button"]').click();
      const proDialog = page.locator('[data-slot="new-bot-dialog"]');
      await expect(proDialog).toBeVisible();
      await expect(proDialog).not.toContainText(
        /Cloud environment|Free trial|this month|free forever/i,
      );
      const place = page.locator('[data-slot="new-bot-place"]');
      const means = page.locator('[data-slot="new-bot-means"]');
      const onThisComputer = /^Computer: (?!Cloud computer$)/;
      const cloudPlace = page.getByRole("menuitemradio", { name: /^Cloud computer/ });
      // This computer is awake, so it is the answer that is already there.
      await expect(place).toHaveAccessibleName(onThisComputer);
      await expectDialogA11yInvariants(page);
      await place.click();
      await expect(cloudPlace).toBeEnabled();
      await cloudPlace.click();
      await expect(place).toHaveAccessibleName("Computer: Cloud computer");
      await expect(means).toHaveText(
        "Works even when your computer sleeps. Pro · 36 min left today.",
      );
      await place.click();
      await page.getByRole("menuitemradio", { name: /While it is awake/ }).click();
      await expect(place).toHaveAccessibleName(onThisComputer);

      // Capture DeskBotNew (desktop & web) in dark and light themes.
      for (const theme of ["dark", "light"] as const) {
        await setTheme(page, theme);
        await recordDesignShot(page, {
          board: "DeskBotNew",
          state: { platform: "desktop", state: "ready" },
          theme,
        });
        await recordDesignShot(page, {
          board: "DeskBotNew",
          state: { platform: "web", state: "ready" },
          theme,
        });
        if (reviewOut) {
          await page.screenshot({
            path: join(reviewOut, `DeskBotNew__ready.${theme}.png`),
          });
        }
      }
      await setTheme(page, "dark");
      await proDialog.getByRole("button", { name: "Cancel" }).click();
      await expect(proDialog).toBeHidden();

      // Navigate to offline "MacBook Pro" -> New Bot defaults to Cloud computer (DeskBotNew state=offline).
      await page.goto(offlineComputerUrl.href, { waitUntil: "domcontentloaded" });
      await sidebar.locator('[data-slot="bots-add-button"]').click();
      const offlineProDialog = page.locator('[data-slot="new-bot-dialog"]');
      await expect(offlineProDialog).toBeVisible();
      await expect(place).toHaveAccessibleName("Computer: Cloud computer");
      await expect(means).toContainText("MacBook Pro is offline, so ");
      for (const theme of ["dark", "light"] as const) {
        await setTheme(page, theme);
        await recordDesignShot(page, {
          board: "DeskBotNew",
          state: { platform: "desktop", state: "offline" },
          theme,
        });
        if (reviewOut) {
          await page.screenshot({
            path: join(reviewOut, `DeskBotNew__offline.${theme}.png`),
          });
        }
      }
      await setTheme(page, "dark");
      await offlineProDialog.getByRole("button", { name: "Cancel" }).click();
      await expect(offlineProDialog).toBeHidden();
      await page.goto(workbenchHref, { waitUntil: "domcontentloaded" });

      // Switch account to Free temporarily -> verify that New Bot locks Cloud computer with "Not on Free" + "Upgrade to Pro".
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
      await expectDialogA11yInvariants(page);
      await place.click();
      await expect(cloudPlace).toHaveAttribute("aria-disabled", "true");
      await expect(cloudPlace).toContainText("Not on Free");
      const upgrade = page.locator('[data-slot="new-bot-upgrade-link"]');
      await expect(upgrade).toHaveText("Upgrade to Pro…");
      for (const theme of ["dark", "light"] as const) {
        await setTheme(page, theme);
        await recordDesignShot(page, {
          board: "DeskBotNew",
          state: { platform: "desktop", state: "freePlan" },
          theme,
        });
        if (reviewOut) {
          await page.screenshot({
            path: join(reviewOut, `DeskBotNew__freePlan.${theme}.png`),
          });
        }
      }
      await setTheme(page, "dark");
      // Clicking "Upgrade to Pro" closes New Bot dialog and navigates to Settings -> Plan and usage.
      await upgrade.click();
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
      await openSettings(page);
      await page
        .getByRole("navigation", { name: "Settings" })
        .getByRole("link", { name: "Plan and usage" })
        .click();
      const planPanel = page.locator('[data-slot="plan-and-usage"]');
      await expect(planPanel).toHaveAttribute("data-plan-state", "pro");
      const cloudTime = planPanel.getByRole("meter", { name: "Cloud computer time" });
      await expect(cloudTime).toHaveAttribute("aria-valuetext", "0.4 h of 1 h");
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
      await expect(cloudTime).toHaveAttribute("aria-valuetext", "0.8 h of 1 h");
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

      // The Computer menu of Settings says how much of the day is left. Nothing keeps the Bot from working yet.
      await expect(page.locator('[data-slot="bot-hindrance"]')).toHaveCount(0);
      const settings = await openBotHome(page, "settings");
      await settings.locator('[data-slot="bot-computer-menu"]').click();
      await expect(cloudPlace).toContainText("left today");
      await page.keyboard.press("Escape");

      // Confirm CloudEnvironmentDO NEVER woke!
      const statusAfterBrowse = (await (
        await service.fetch(`/v1/cloud/environments/${cloudEnv.id}`, {
          headers: { Authorization: `Bearer ${account.sessionToken}` },
        })
      ).json()) as { state: string };
      expect(statusAfterBrowse.state).toBe("hibernated");

      // 5. Open Nova (Offline Local Bot -> ZERO WAKE!) -> verify that it says so, with Move to the cloud!
      await sidebar.locator(`[data-slot="bot-row"][data-bot-id="${offlineBotId}"]`).click();
      await expect(
        page.getByText(
          "Offline local Bot conversation remains readable without MacBook Pro online.",
        ),
      ).toBeVisible();
      const offlineNotice = page.locator('[data-slot="message-composer-note"]');
      await expect(offlineNotice).toContainText(
        "MacBook Pro is offline. What you send waits in this browser.",
      );
      await expect(offlineNotice.getByRole("button", { name: "Move to the cloud…" })).toBeVisible();
      if (reviewOut) {
        await page.screenshot({ path: join(reviewOut, "DeskBotChat--env-localOffline.png") });
      }

      // 6. Exhaust 100% daily cloud quota (add 720s -> >= 3600s) -> verify Plan & Usage (`quotaExhausted`), the notice of the Bot, and the lock in New Bot!
      await recordUsageSeconds(720, "settle-pro-100pct");

      // Check DeskPlanUsage quotaExhausted screenshot
      await page.goto(planSettingsHref, {
        waitUntil: "domcontentloaded",
      });
      await expect(page.locator('[data-slot="plan-and-usage"]')).toHaveAttribute(
        "data-plan-state",
        "quotaExhausted",
      );
      await expect(page.locator('[data-slot="plan-and-usage"]')).toContainText("Used up today");
      await expect(page.locator('[data-slot="plan-exhausted-note"]')).toBeVisible();
      if (reviewOut) {
        await page.screenshot({ path: join(reviewOut, "DeskPlanUsage--quotaExhausted.png") });
      }

      // Close settings -> open Iris -> verify that the used-up day stands above the message field and words wait in this browser, while history remains viewable!
      await page.getByRole("button", { name: "Close settings" }).click();
      await sidebar.locator(`[data-slot="bot-row"][data-bot-id="${cloudBotId}"]`).click();
      await expect(
        page.getByText("Fixed pointerup handling on checkout and opened PR #42."),
      ).toBeVisible();
      const quotaNotice = page.locator('[data-slot="bot-quota-notice"]');
      await expect(quotaNotice).toContainText("Today\u2019s Cloud computer time is used up");
      await expect(quotaNotice.getByRole("button", { name: "See plans" })).toBeVisible();
      const moveHere = quotaNotice.getByRole("button", { name: "Move to your computer…" });
      await expect(moveHere).toBeVisible();
      // What is written waits in this browser, and wakes nothing.
      const message = page.getByRole("textbox", { name: "Message Iris" });
      await message.fill("Go on");
      await message.press("Enter");
      await expect(message).toHaveValue("");
      const waits = page.locator('[data-slot="bot-message-line"]');
      await expect(waits).toContainText("Waits for the Cloud computer. Kept in this browser");
      await waits.getByRole("button", { name: "Cancel" }).click();
      await expect(waits).toContainText("Canceled");
      if (reviewOut) {
        await page.screenshot({ path: join(reviewOut, "DeskBotChat--env-quotaExhausted.png") });
      }

      // Moving it opens the Bot migration dialog!
      await moveHere.click();
      await expect(page.locator('[data-slot="bot-migration-dialog"]')).toBeVisible();
      await page
        .locator('[data-slot="bot-migration-dialog"]')
        .getByRole("button", { name: "Cancel" })
        .click();

      // Open New Bot dialog while Pro daily cloud quota is exhausted -> verify Cloud option locked + "Upgrade to Max" link!
      await sidebar.locator('[data-slot="bots-add-button"]').click();
      const newBotDialog = page.locator('[data-slot="new-bot-dialog"]');
      await expect(newBotDialog).toBeVisible();
      await expectDialogA11yInvariants(page);
      await place.click();
      await expect(cloudPlace).toHaveAttribute("aria-disabled", "true");
      await expect(cloudPlace).toContainText("Today's cloud time used up");
      await expect(upgrade).toHaveText("Upgrade to Max…");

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
      await page.goto(planSettingsHref, {
        waitUntil: "domcontentloaded",
      });
      await expect(page.locator('[data-slot="plan-and-usage"]')).toHaveAttribute(
        "data-plan-state",
        "max",
      );
      await expect(page.locator('[data-slot="plan-and-usage"]')).toContainText("of 4 h");
      await expect(
        page.locator('[data-slot="settings-account-card"] [data-slot="account-plan-badge"]'),
      ).toHaveText("Max");
      await page.getByRole("button", { name: "Close settings" }).click();
      await expect(sidebar.locator('[data-slot="account-plan-badge"]')).toHaveCount(0);
    } finally {
      await context.close();
      await linked?.dispose();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
