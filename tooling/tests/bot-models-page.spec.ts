import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { startFakeModelProvider, type FakeModelProvider } from "./fake-model-provider.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";

// SIGO-805: Settings > Models (DeskModels) + Manage / Replace key / Check again / Disconnect
// (DeskAddProvider) against a real isolated herdr-core and local fake Anthropic HTTP server.

test.describe("Settings > Models: manage, replace key, check again, and disconnect (SIGO-805)", () => {
  test.setTimeout(90_000);

  test("replaces an Anthropic key and disconnects it by switching its Bot to a replacement model", async ({
    browser,
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-models-page-e2e-");
    const fakeBin = join(root, "fake-bin");
    mkdirSync(fakeBin, { recursive: true });
    for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
      writeFileSync(join(root, profile), `export PATH="${fakeBin}:/usr/bin:/bin"\n`);
    }
    // Install a ready Codex coding plan so it is available as a replacement model on Disconnect.
    const codexShim = join(fakeBin, "codex");
    writeFileSync(codexShim, "#!/bin/sh\necho 'codex 0.99.0'\n", { mode: 0o755 });
    chmodSync(codexShim, 0o755);

    const firstKey = "sk-ant-e2e-first-key-4f2a";
    const badKey = "sk-ant-e2e-wrong-key-0000";
    const secondKey = "sk-ant-e2e-second-key-9e8b";

    const core = await startCore(join(root, "core"), "models-page-e2e");
    let fakeAnthropic: FakeModelProvider | undefined;
    let localEnv: BrowserBotEnvironment | undefined;

    try {
      fakeAnthropic = await startFakeModelProvider({
        validApiKeys: [firstKey],
        replyText: ({ model }) => `Reply from ${model}`,
      });
      localEnv = await startBrowserBotEnvironment({
        browser,
        root,
        coreSocket: core.socketPath,
        env: {
          SIGO_TEST_MODE: "1",
          SIGO_MODEL_PROVIDER_BASE_URLS: JSON.stringify({ anthropic: fakeAnthropic.baseUrl }),
        },
      });
      await page.emulateMedia({ colorScheme: "dark" });
      await localEnv.signIn(page);
      const owner = await localEnv.owner();

      // Create Bot Iris on this computer and ensure Codex is discovered.
      const createBotRes = await owner(BOT_API_PATHS.create, {
        name: "Iris",
        preset: "blank",
        avatar: { seed: 3, tone: 2 },
      });
      expect(createBotRes.status).toBe(200);
      const { bot } = z
        .object({ bot: z.object({ id: z.string() }) })
        .parse(await createBotRes.json());

      // Trigger initial CLI detection so Codex appears Ready on Settings > Models.
      const detectRes = await owner("/api/models/cli/detect", {});
      expect(detectRes.status).toBe(200);

      // Navigate directly to Settings > Models (and verify Models appears in Settings nav).
      const modelsUrl = new URL(localEnv.href);
      modelsUrl.searchParams.set("settings", "models");
      await page.goto(modelsUrl.href, { waitUntil: "domcontentloaded" });

      const settingsNav = page.getByRole("navigation", { name: "Settings" });
      await expect(settingsNav.getByRole("link", { name: "Models" })).toHaveAttribute(
        "aria-current",
        "page",
      );

      const modelsPage = page.locator('[data-slot="models-settings-page"]');
      await expect(modelsPage).toBeVisible({ timeout: 15_000 });
      await expect(
        modelsPage.locator('[data-slot="models-provider-row"][data-provider-id="codex"]'),
      ).toBeVisible({ timeout: 15_000 });

      // 1. Connect Anthropic from Models page (+ Add provider).
      await modelsPage.locator('[data-slot="models-computer-add"]').first().click();
      const dialog = page.locator('[data-slot="add-provider-dialog"]');
      await expect(dialog).toBeVisible();
      await dialog.locator('[data-slot="add-provider-row"][data-provider-id="anthropic"]').click();
      await dialog.getByLabel("API key").fill(firstKey);
      await dialog.locator('[data-slot="add-provider-submit"]').click();
      await expect(dialog.getByRole("heading", { name: "Anthropic connected" })).toBeVisible({
        timeout: 15_000,
      });
      await dialog.locator('[data-slot="add-provider-done"]').click();
      await expect(dialog).toBeHidden();

      // Assign Bot Iris to the newly connected Anthropic credential.
      const overviewAfterConnect = z
        .object({
          credentials: z.array(
            z.object({ id: z.string(), provider: z.string(), keyLast4: z.string() }),
          ),
        })
        .parse(await (await owner("/api/models/overview", {})).json());
      const anthCred = overviewAfterConnect.credentials.find((c) => c.provider === "anthropic");
      expect(anthCred?.keyLast4).toBe("4f2a");
      if (!anthCred) throw new Error("Expected Anthropic credential to be saved.");

      const slotRes = await owner("/api/models/slots/update", {
        botId: bot.id,
        brain: {
          mode: "byok_api",
          provider: "anthropic",
          modelId: "claude-sonnet-4-6",
          credentialId: anthCred.id,
        },
      });
      expect(slotRes.status).toBe(200);

      // Reload Models page so updated Bot usage ("Used by Iris") renders immediately.
      await page.reload({ waitUntil: "domcontentloaded" });
      const anthRow = modelsPage.locator(
        '[data-slot="models-provider-row"][data-provider-id="anthropic"]',
      );
      await expect(anthRow).toBeVisible({ timeout: 15_000 });
      await expect(anthRow).toContainText("••••4f2a");
      await expect(anthRow).toContainText("Used by Iris");

      // 2. Click Anthropic row -> Manage step, then Replace key.
      await anthRow.locator('[data-slot="models-provider-row-trigger"]').click();
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('[data-slot="add-provider-manage"]')).toBeVisible();
      await expect(dialog).toContainText("••••4f2a");
      await expect(dialog).toContainText("Iris");

      await dialog.locator('[data-slot="add-provider-replace-trigger"]').click();
      await expect(dialog.getByRole("heading", { name: "Replace Anthropic key" })).toBeVisible();

      // 2a. Invalid replacement key fails cleanly and leaves old key (4f2a) untouched.
      await dialog.getByLabel("New API key").fill(badKey);
      await dialog.locator('[data-slot="add-provider-submit"]').click();
      await expect(dialog.locator('[data-slot="add-provider-error"]')).toContainText(
        "Anthropic didn't accept this key.",
        { timeout: 15_000 },
      );
      const afterBadReplace = z
        .object({ credentials: z.array(z.object({ keyLast4: z.string() })) })
        .parse(await (await owner("/api/models/overview", {})).json());
      expect(afterBadReplace.credentials[0]?.keyLast4).toBe("4f2a");

      // 2b. Valid replacement key verifies and swaps atomically, returning to Manage with ••••9e8b.
      fakeAnthropic.setValidApiKeys([secondKey]);
      await dialog.getByLabel("New API key").fill(secondKey);
      await dialog.locator('[data-slot="add-provider-submit"]').click();
      await expect(dialog.locator('[data-slot="add-provider-manage"]')).toBeVisible({
        timeout: 15_000,
      });
      await expect(dialog).toContainText("••••9e8b");

      // 3. Check again detects revocation and updates status.
      fakeAnthropic.setFailureMode("invalid_key");
      await dialog.locator('[data-slot="add-provider-check-again"]').click();
      await expect(dialog).toContainText("Key rejected", { timeout: 15_000 });

      // 4. Disconnect switches Iris to Codex and deletes the Anthropic key atomically.
      await dialog.locator('[data-slot="add-provider-disconnect-trigger"]').click();
      await expect(dialog.getByRole("heading", { name: "Disconnect Anthropic?" })).toBeVisible();
      await expect(dialog).toContainText("Iris uses it; choose what it thinks with instead.");
      await expect(dialog.locator('[data-slot="add-provider-replacement-picker"]')).toContainText(
        "Codex · coding plan",
      );
      await dialog.locator('[data-slot="add-provider-disconnect-confirm"]').click();
      await expect(dialog).toBeHidden({ timeout: 15_000 });

      await expect(anthRow).toHaveCount(0);
      const finalOverview = z
        .object({
          credentials: z.array(z.unknown()),
          botModel: z.object({
            brain: z.object({ mode: z.string(), cliKind: z.string().optional() }),
          }),
        })
        .parse(await (await owner("/api/models/overview", { botId: bot.id })).json());
      expect(finalOverview.credentials).toHaveLength(0);
      expect(finalOverview.botModel.brain).toMatchObject({
        mode: "subscription_cli",
        cliKind: "codex",
      });
    } finally {
      await localEnv?.dispose();
      await fakeAnthropic?.close();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
