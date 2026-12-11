import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// SIGO-374 / SIGO-637: the Bot settings `Bot model` section (ADR-0057, decision 0119).
// Each coding plan shows its Model readiness and fix, discovery refreshes on its own when the
// window regains focus (so an external install turns `Not found` into `Ready`), a used-up limit
// reads `Limit reached` with its reset time, and API keys / custom endpoints stay masked and
// SSRF-guarded.

/** Records the page as a DeskBotChat settings state for `pnpm design:conformance` (no-op without SIGO_DESIGN_SHOTS). */
const designShot = (page: Page, model: string) =>
  recordDesignShot(page.locator('[data-slot="bot-home-panel"]'), {
    board: "DeskBotChat",
    state: { platform: "desktop", panel: "settings", env: "online", model },
    theme: "dark",
  });

const RETIRED_COPY = ["Brain model slot", "BYOK", "Subscription CLI", "Hosted", "Scan CLIs"];

test.describe("Bot model settings and Model readiness (SIGO-374, SIGO-637)", () => {
  test.setTimeout(90_000);

  test("readiness follows an external install, a used-up limit, and saved API keys", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-model-e2e-");
    const fakeBin = join(root, "fake-bin");
    mkdirSync(fakeBin, { recursive: true });
    // Companion's HOME is `root`; each login shell puts `fakeBin` on PATH. Codex is installed
    // into it later, while the Bot settings are open, to stand in for an external install.
    for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
      writeFileSync(join(root, profile), `export PATH="${fakeBin}:$PATH"\n`);
    }

    const core = await startCore(join(root, "core"), "model-e2e");
    let localEnv: LocalEnvironment | undefined;

    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      await page.emulateMedia({ colorScheme: "dark" });
      await localEnv.signIn(page);
      const owner = await localEnv.owner();
      await page.goto(localEnv.href, { waitUntil: "domcontentloaded" });

      // 1. Create a Bot, then open Bot settings.
      const sidebar = page.getByRole("complementary", { name: "Sidebar" });
      await sidebar.locator('[data-slot="bots-empty-new"]').click();
      const dialog = page.locator('[data-slot="new-bot-dialog"]');
      await dialog.locator('[data-preset="blank"]').click();
      await dialog.getByLabel("Name").fill("Nova");
      await dialog.getByRole("button", { name: /^Create/ }).click();
      await expect(dialog).toBeHidden();

      await page.locator('[data-slot="bot-header-capsule"]').click();
      const homePanel = page.locator('[data-slot="bot-home-panel"]');
      await homePanel.getByRole("button", { name: "Bot settings" }).click();
      const section = homePanel.locator('[data-slot="bot-model-settings"]');
      await expect(section).toBeVisible();

      // 2. No coding plan is installed: the Bot has no model and Codex reads `Not found`.
      const plans = section.getByRole("radiogroup", { name: "Coding plan" });
      const codexRow = section.locator('[data-slot="coding-plan-row"][data-coding-plan="codex"]');
      await expect(section).toContainText("No coding plan is ready on this computer yet.");
      await expect(codexRow.locator('[data-slot="model-readiness"]')).toHaveText("Not found");
      await expect(codexRow.getByRole("link", { name: "Install guide" })).toBeVisible();
      await expect(section.locator('[data-slot="bot-model-footnote"]')).toContainText(
        "Checked on this computer",
      );
      for (const retired of RETIRED_COPY) {
        await expect(homePanel).not.toContainText(retired);
      }
      await designShot(page, "noModel");

      // 3. Install Codex outside Sigo, then return to the window: discovery refreshes on focus.
      const codexShim = join(fakeBin, "codex");
      writeFileSync(codexShim, "#!/bin/sh\necho 'codex 0.99.0'\n", { mode: 0o755 });
      chmodSync(codexShim, 0o755);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(codexRow.locator('[data-slot="model-readiness"]')).toHaveText("Ready", {
        timeout: 20_000,
      });

      // 4. Choose Codex as the Bot model.
      await plans.getByRole("radio", { name: "Codex" }).click();
      await expect(plans.getByRole("radio", { name: "Codex" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(section).not.toContainText("No coding plan is ready");
      await designShot(page, "ready");

      // 5. Codex reports its limit used up: readiness is pushed as `Limit reached` with the reset.
      const reportRes = await owner("/api/models/quota/report", {
        subscriptionKey: "cli:codex",
        resetsAt: Date.now() + 30 * 60_000,
        reason: "5-hour usage limit reached",
      });
      expect(reportRes.status).toBe(200);
      await expect(codexRow.locator('[data-slot="model-readiness"]')).toContainText(
        /^Limit reached · resets \d{1,2}:\d{2}/,
      );
      await designShot(page, "limitReached");
      expect(
        (await owner("/api/models/quota/clear", { subscriptionKey: "cli:codex" })).status,
      ).toBe(200);
      await expect(codexRow.locator('[data-slot="model-readiness"]')).toHaveText("Ready");

      // 6. Save an API key: only the masked hint is ever shown or returned.
      await section.locator('[data-slot="bot-model-type"][data-type="byok_api"]').click();
      await section.locator('[data-slot="add-credential-toggle"]').click();
      const form = section.locator('[data-slot="add-credential-form"]');
      const secretKey = "sk-ant-playwright-secret-99887766";
      await form.getByLabel("Label").fill("Work Anthropic");
      await form.getByLabel("Model ID").fill("claude-sonnet-4-5");
      await form.getByLabel("API key").fill(secretKey);
      await form.getByRole("button", { name: "Verify & save" }).click();

      const savedRow = section.locator('[data-slot="saved-credential-row"]');
      await expect(savedRow).toHaveCount(1);
      await expect(savedRow).toContainText("Work Anthropic");
      await expect(savedRow).toContainText("sk-a...7766");
      await expect(savedRow).not.toContainText(secretKey);
      await expect(section.getByRole("radio", { name: "Work Anthropic" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      const overviewText = await (await owner("/api/models/overview", {})).text();
      expect(overviewText).toContain("Work Anthropic");
      expect(overviewText).not.toContain(secretKey);

      // 7. Custom endpoints must be public HTTPS (SSRF guard).
      await section.locator('[data-slot="bot-model-type"][data-type="custom_https"]').click();
      await section.locator('[data-slot="add-credential-toggle"]').click();
      await form.getByLabel("Label").fill("Bad Plain HTTP");
      await form.getByLabel("Endpoint URL").fill("http://api.example.com/v1");
      await form.getByLabel("Model ID").fill("gpt-4o-mini");
      await form.getByLabel("API key").fill("sk-custom-test-1234");
      await form.getByRole("button", { name: "Verify & save" }).click();
      const formError = form.locator('[data-slot="credential-form-error"]');
      await expect(formError).toContainText("HTTPS");
      await form.getByLabel("Endpoint URL").fill("https://127.0.0.1:8443/v1");
      await form.getByRole("button", { name: "Verify & save" }).click();
      await expect(formError).toContainText("private or reserved");
      await form.getByRole("button", { name: "Cancel" }).click();
    } finally {
      await localEnv?.dispose();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
