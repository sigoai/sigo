import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { startFakeModelProvider, type FakeModelProvider } from "./fake-model-provider.ts";

// SIGO-807: runtime API key health transitions (`invalid_key` -> Key rejected -> Replace key ->
// recovery, and `out_of_credit` -> Out of credit card with Add credit link) against a real
// isolated herdr-core and local fake Anthropic HTTP provider.

test.describe("Bot runtime credential health and repair cards (SIGO-807)", () => {
  test.setTimeout(120_000);

  test("401 marks Key rejected, Replace key recovers answering, and billing failure shows Out of credit", async ({
    browser,
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-cred-runtime-e2e-");
    const initialKey = "sk-ant-e2e-initial-11112222";
    const replacementKey = "sk-ant-e2e-replaced-33334444";
    const core = await startCore(join(root, "core"), "cred-runtime-e2e");
    let fakeAnthropic: FakeModelProvider | undefined;
    let localEnv: BrowserBotEnvironment | undefined;

    try {
      fakeAnthropic = await startFakeModelProvider({
        validApiKeys: [initialKey],
        replyText: ({ model }) => `Anthropic live reply from ${model}`,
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
      await page.goto(localEnv.href, { waitUntil: "domcontentloaded" });

      // 1. Create a Bot and connect Anthropic with the initial working key.
      const sidebar = page.getByRole("complementary", { name: "Sidebar" });
      await sidebar.locator('[data-slot="bots-empty-new"]').click();
      const newBotDialog = page.locator('[data-slot="new-bot-dialog"]');
      await expect(newBotDialog).toBeVisible();
      await newBotDialog.getByLabel("Name").fill("Iris");
      await newBotDialog.getByRole("button", { name: /^Create/ }).click();
      await expect(newBotDialog).toBeHidden();

      await page.locator('[data-slot="bot-header-capsule"]').click();
      const homePanel = page.locator('[data-slot="bot-home-panel"]');
      await homePanel.getByRole("button", { name: "Bot settings" }).click();
      const section = homePanel.locator('[data-slot="bot-model-settings"]');
      await expect(section).toBeVisible();

      // Add provider… ends the Provider menu (decision 0137).
      await section.locator('[data-slot="bot-model-provider"]').click();
      await page.locator('[data-slot="add-provider-row-button"]').click();
      const addDialog = page.locator('[data-slot="add-provider-dialog"]');
      await expect(addDialog).toBeVisible();
      await addDialog
        .locator('[data-slot="add-provider-row"][data-provider-id="anthropic"]')
        .click();
      await addDialog.getByLabel("API key").fill(initialKey);
      await addDialog.locator('[data-slot="add-provider-submit"]').click();
      await expect(addDialog.getByRole("heading", { name: "Anthropic connected" })).toBeVisible({
        timeout: 15_000,
      });
      await addDialog.locator('[data-slot="add-provider-done"]').click();
      await expect(addDialog).toBeHidden();

      // Close settings panel and verify Iris answers with the initial key.
      await page.locator('[data-slot="bot-header-capsule"]').click();
      const composer = page.getByLabel("Message Iris");
      await expect(composer).toBeVisible();
      await composer.fill("Ping before revocation");
      await composer.press("Enter");
      await expect(page.getByText("Anthropic live reply from claude-sonnet-4-6")).toBeVisible({
        timeout: 20_000,
      });

      // 2. Revoke the initial key on the fake provider -> next turn returns 401 -> Key rejected.
      fakeAnthropic.setValidApiKeys([replacementKey]);
      await composer.fill("Ping after revocation");
      await composer.press("Enter");

      const headerStatus = page.locator('[data-slot="bot-header-readiness"]');
      await expect(headerStatus).toHaveText("Key rejected", { timeout: 20_000 });
      await expect(headerStatus).toHaveAttribute("data-state", "credential_rejected");

      const fixCard = page.locator('[data-slot="bot-model-fix-card"]');
      await expect(fixCard).toBeVisible();
      await expect(fixCard).toContainText("Anthropic rejected Iris's API key");
      await expect(fixCard.getByRole("button", { name: "Choose another model" })).toBeVisible();
      const replaceFixBtn = fixCard.getByRole("button", { name: "Replace key" });
      await expect(replaceFixBtn).toBeVisible();
      await page.screenshot({ path: test.info().outputPath("e2e-key-rejected.png") });

      // 3. Click Replace key on the fix card -> opens AddProviderDialog directly on the replace step.
      await replaceFixBtn.click();
      await expect(addDialog).toBeVisible();
      await expect(addDialog.getByRole("heading", { name: "Replace Anthropic key" })).toBeVisible();
      await addDialog.getByLabel("New API key").fill(replacementKey);
      await addDialog.locator('[data-slot="add-provider-submit"]').click();

      await expect(addDialog.locator('[data-slot="add-provider-manage"]')).toBeVisible({
        timeout: 15_000,
      });
      await expect(addDialog).toContainText("••••4444");
      await expect(addDialog).not.toContainText(replacementKey);
      await addDialog.getByRole("button", { name: "Close" }).click();
      await expect(addDialog).toBeHidden();

      // Fix card & header warning are gone -> Iris answers again.
      await expect(headerStatus).toHaveCount(0);
      await expect(fixCard).toHaveCount(0);

      fakeAnthropic.setReplyText(({ model }) => `Anthropic recovered reply from ${model}`);
      await composer.fill("Ping after replace");
      await composer.press("Enter");
      await expect(page.getByText("Anthropic recovered reply from claude-sonnet-4-6")).toBeVisible({
        timeout: 20_000,
      });

      // 4. Flip provider to out_of_credit -> next turn shows Out of credit + Add credit billing link.
      fakeAnthropic.setFailureMode("out_of_credit");
      await composer.fill("Ping out of credit");
      await composer.press("Enter");

      await expect(headerStatus).toHaveText("Out of credit", { timeout: 20_000 });
      await expect(fixCard).toBeVisible();
      await expect(fixCard).toContainText("Iris paused: your Anthropic account is out of credit");
      const addCreditLink = fixCard.getByRole("link", { name: "Add credit" });
      await expect(addCreditLink).toBeVisible();
      await expect(addCreditLink).toHaveAttribute(
        "href",
        "https://console.anthropic.com/settings/billing",
      );
      await page.screenshot({ path: test.info().outputPath("e2e-out-of-credit.png") });
    } finally {
      await localEnv?.dispose();
      await fakeAnthropic?.close();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
