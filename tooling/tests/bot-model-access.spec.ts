import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// SIGO-374 Playwright verification for DeskBotNew local coding agent auto-detection
// and Bot/environment model credentials, SSRF-guarded custom HTTPS validation,
// ModelSlotConfig updates, and environment-scoped Waiting: quota banner lifecycle.

test.describe("Bot model access, CLI detection, and quota settings (SIGO-374)", () => {
  test.setTimeout(90_000);

  test("DeskBotNew auto-detects local CLI into collapsed line and Bot settings manage BYOK, SSRF checks, slots, and quota banner", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-model-e2e-");
    const fakeBin = join(root, "fake-bin");
    mkdirSync(fakeBin, { recursive: true });
    // Install a deterministic executable `codex` shim that the login shell profiles in the test HOME
    // put on PATH, so host runtime discovery finds Codex (signed in: the shim exits 0).
    const codexShim = join(fakeBin, "codex");
    writeFileSync(codexShim, "#!/bin/sh\necho 'codex 0.99.0'\n", { mode: 0o755 });
    chmodSync(codexShim, 0o755);
    for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
      writeFileSync(join(root, profile), `export PATH="${fakeBin}:$PATH"\n`);
    }

    const core = await startCore(join(root, "core"), "model-e2e");
    let localEnv: LocalEnvironment | undefined;

    try {
      localEnv = await startLocalEnvironment({
        root,
        coreSocket: core.socketPath,
      });
      await localEnv.signIn(page);
      const owner = await localEnv.owner();

      await page.goto(localEnv.href, { waitUntil: "domcontentloaded" });

      // 1. Open DeskBotNew and verify auto-detected local coding CLI collapsed default + "Change" expansion.
      const sidebar = page.getByRole("complementary", { name: "Sidebar" });
      await sidebar.locator('[data-slot="bots-empty-new"]').click();

      const dialog = page.locator('[data-slot="new-bot-dialog"]');
      await expect(dialog).toBeVisible();

      const agentSelector = dialog.locator('[data-slot="bot-agent-selector"]');
      await expect(agentSelector).toHaveAttribute("data-agent-detected", "true");
      await expect(agentSelector).toContainText("Detected locally · uses your own subscription");

      // Expand via "Change" and verify Codex is detected while allowing switching.
      await agentSelector.getByRole("button", { name: "Change" }).click();
      await expect(
        dialog.locator('[data-slot="bot-agent-option"][data-agent-id="codex"]'),
      ).toHaveAttribute("data-detected", "true");
      await dialog.locator('[data-slot="bot-agent-option"][data-agent-id="codex"]').click();
      await agentSelector.getByRole("button", { name: "Done" }).click();
      await expect(agentSelector).toContainText("Codex");

      // Create the Bot.
      await dialog.getByRole("button", { name: /Create/ }).click();
      await expect(dialog).toBeHidden();
      await expect(page.locator('[data-slot="bot-header-capsule"]')).toContainText("Nova");

      // 2. Open Bot Home -> Settings -> Models and credentials.
      await page.locator('[data-slot="bot-header-capsule"]').click();
      const homePanel = page.locator('[data-slot="bot-home-panel"]');
      await expect(homePanel).toBeVisible();
      await homePanel.getByRole("button", { name: "Bot settings" }).click();

      const modelSection = homePanel.locator('[data-slot="bot-model-settings"]');
      await expect(modelSection).toBeVisible();

      // 3. Add an encrypted BYOK API key and verify only masked keyHint is shown (never plaintext).
      await modelSection.locator('[data-slot="add-credential-toggle"]').click();
      const form = modelSection.locator('[data-slot="add-credential-form"]');
      await expect(form).toBeVisible();

      const secretKey = "sk-ant-playwright-secret-99887766";
      await form.getByLabel("Label").fill("Work Anthropic");
      await form.getByLabel("Model ID").fill("claude-sonnet-4-5");
      await form.getByLabel("API key").fill(secretKey);
      await form.getByRole("button", { name: "Verify & save" }).click();

      const savedRow = modelSection.locator('[data-slot="saved-credential-row"]');
      await expect(savedRow).toHaveCount(1);
      await expect(savedRow).toContainText("Work Anthropic");
      await expect(savedRow).toContainText("sk-a...7766");
      await expect(savedRow).not.toContainText(secretKey);

      // Verify API overview returns masked metadata without plaintext secret.
      const overviewRes = await owner("/api/models/overview", {});
      expect(overviewRes.status).toBe(200);
      const overviewText = await overviewRes.text();
      expect(overviewText).toContain("Work Anthropic");
      expect(overviewText).not.toContain(secretKey);

      // 4. Reject non-HTTPS custom endpoint and private IP custom endpoint via SSRF guard.
      await modelSection.locator('[data-slot="add-credential-toggle"]').click();
      await form.locator('[data-slot="credential-kind-option"][data-kind="custom_https"]').click();
      await form.getByLabel("Label").fill("Bad Plain HTTP");
      await form.getByLabel("HTTPS endpoint URL").fill("http://api.example.com/v1");
      await form.getByLabel("Model ID").fill("gpt-4o-mini");
      await form.getByLabel("API key").fill("sk-custom-test-1234");
      await form.getByRole("button", { name: "Verify & save" }).click();

      const formErr = form.locator('[data-slot="credential-form-error"]');
      await expect(formErr).toContainText("HTTPS");

      await form.getByLabel("HTTPS endpoint URL").fill("https://127.0.0.1:8443/v1");
      await form.getByRole("button", { name: "Verify & save" }).click();
      await expect(formErr).toContainText("private or reserved");
      await form.getByRole("button", { name: "Cancel" }).click();

      // 5. Switch Brain billing mode to BYOK API key and verify persistence.
      await modelSection.locator('[data-slot="model-mode-option"][data-mode="byok_api"]').click();
      await expect(
        modelSection.locator('[data-slot="model-mode-option"][data-mode="byok_api"]'),
      ).toHaveAttribute("aria-checked", "true");

      // 6. Report environment-scoped subscription quota exhaustion and verify Waiting: quota banner + Retry now.
      const reportRes = await owner("/api/models/quota/report", {
        subscriptionKey: "cli:codex",
        resetsAt: Date.now() + 30 * 60_000,
        reason: "5-hour usage limit reached",
      });
      expect(reportRes.status).toBe(200);

      // Re-scan/refresh triggers overview update; banner shows Waiting: quota.
      await modelSection.locator('[data-slot="rescan-cli-button"]').click();
      const quotaBanner = modelSection.locator('[data-slot="quota-window-banner"]');
      await expect(quotaBanner).toBeVisible();
      await expect(quotaBanner).toContainText("Waiting: quota (cli:codex)");
      await expect(quotaBanner).toContainText("Resumes in");

      await quotaBanner.getByRole("button", { name: "Retry now" }).click();
      await expect(quotaBanner).toBeHidden();
    } finally {
      await localEnv?.dispose();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
