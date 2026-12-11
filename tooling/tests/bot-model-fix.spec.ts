import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// SIGO-638: a Bot whose model is not Ready never gets a doomed turn (ADR-0057, decision 0119).
// The header shows the readiness and a fix card sits in the composer position with Send disabled
// for every readiness, `No model` included (Companion daemon tests cover the server refusing a
// send that adds nothing), and New Bot shows the coding plan Companion picks automatically.

const chatShot = (page: Page, model: string) =>
  recordDesignShot(page.locator('main[aria-label$=" session"]'), {
    board: "DeskBotChat",
    state: { platform: "desktop", panel: "closed", env: "online", model },
    theme: "dark",
  });

const newBotShot = (page: Page, model: string) =>
  recordDesignShot(page.locator('[data-slot="new-bot-dialog"]'), {
    board: "DeskBotNew",
    state: { platform: "desktop", step: "dialog", env: "local", model },
    theme: "dark",
  });

test.describe("Bot model fix card and auto-picked model (SIGO-638)", () => {
  test.setTimeout(90_000);

  test("a Bot without a ready model shows its fix instead of sending, and New Bot picks a ready coding plan", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-model-fix-e2e-");
    const fakeBin = join(root, "fake-bin");
    mkdirSync(fakeBin, { recursive: true });
    // Companion's HOME is `root`; each login shell puts `fakeBin` on PATH, where the test
    // installs and removes a stand-in Codex.
    for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
      writeFileSync(join(root, profile), `export PATH="${fakeBin}:$PATH"\n`);
    }
    const codexShim = join(fakeBin, "codex");

    const core = await startCore(join(root, "core"), "model-fix-e2e");
    let localEnv: LocalEnvironment | undefined;

    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      await page.emulateMedia({ colorScheme: "dark" });
      await localEnv.signIn(page);
      const owner = await localEnv.owner();
      await page.goto(localEnv.href, { waitUntil: "domcontentloaded" });

      // 1. Nothing is installed: New Bot says no model is ready, and Create still works.
      const sidebar = page.getByRole("complementary", { name: "Sidebar" });
      await sidebar.locator('[data-slot="bots-empty-new"]').click();
      const dialog = page.locator('[data-slot="new-bot-dialog"]');
      const modelLine = dialog.locator('[data-slot="new-bot-model"]');
      await expect(modelLine).toContainText("No model ready");
      await expect(modelLine.getByRole("button", { name: "Choose…" })).toBeVisible();
      await newBotShot(page, "noModel");
      await dialog.locator('[data-preset="blank"]').click();
      await dialog.getByLabel("Name").fill("Nova");
      await dialog.getByRole("button", { name: /^Create/ }).click();
      await expect(dialog).toBeHidden();

      // 2. The new Bot reads `No model` in the header and shows its fix card.
      const header = page.locator('[data-slot="bot-header-capsule"]');
      await expect(header.locator('[data-slot="bot-header-readiness"]')).toHaveText("No model");
      const fixCard = page.locator('[data-slot="bot-model-fix-card"]');
      await expect(fixCard).toContainText("Nova has no model yet");
      const novaComposer = page.getByLabel("Message Nova");
      await novaComposer.fill("Hello");
      await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
      await novaComposer.press("Enter");
      await expect(novaComposer).toHaveValue("Hello");
      await expect(page.locator('[data-slot="bot-user-message"]')).toHaveCount(0);
      await chatShot(page, "noModel");
      await fixCard.getByRole("button", { name: "Open model settings" }).click();
      await expect(
        page.locator('[data-slot="bot-home-panel"] [data-slot="bot-model-settings"]'),
      ).toBeVisible();
      await page.getByRole("button", { name: "Home", exact: true }).click();

      // 3. Codex gets installed outside Sigo: the next New Bot picks it automatically.
      writeFileSync(codexShim, "#!/bin/sh\necho 'codex 0.99.0'\n", { mode: 0o755 });
      await sidebar.locator('[data-slot="bots-add-button"]').click();
      await expect(modelLine).toHaveAttribute("data-coding-plan", "codex", { timeout: 20_000 });
      await expect(modelLine).toContainText("Codex");
      await expect(modelLine).toContainText("Coding plan · Ready · picked automatically");
      await newBotShot(page, "autoPicked");
      await dialog.locator('[data-preset="blank"]').click();
      await dialog.getByLabel("Name").fill("Iris");
      await dialog.getByRole("button", { name: /^Create/ }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByLabel("Message Iris")).toBeVisible();
      await expect(header.locator('[data-slot="bot-header-readiness"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="bot-model-fix-card"]')).toHaveCount(0);
      const created = await (await owner("/api/bots", {})).json();
      const iris = (created as { bots: Array<{ id: string; name: string }> }).bots.find(
        (bot) => bot.name === "Iris",
      );
      const irisOverview = await (await owner("/api/models/overview", { botId: iris?.id })).json();
      expect(irisOverview).toMatchObject({
        botModel: { brain: { cliKind: "codex" } },
        readiness: { state: "ready" },
      });

      // 4. Codex is uninstalled outside Sigo and discovery runs again: the header reads `Not found`, and the fix card shows the install steps. The draft stays and
      // Send stays disabled, so no doomed turn is created.
      const irisComposer = page.getByLabel("Message Iris");
      await irisComposer.fill("Draft the release notes");
      unlinkSync(codexShim);
      expect((await owner("/api/models/cli/detect", {})).status).toBe(200);
      const irisFix = page.locator('[data-slot="bot-model-fix-card"]');
      await expect(irisFix).toContainText("Codex is not installed on this computer", {
        timeout: 20_000,
      });
      await expect(irisFix).toContainText("npm install -g @openai/codex");
      await expect(irisFix.getByRole("button", { name: "Install guide" })).toBeVisible();
      await expect(header.locator('[data-slot="bot-header-readiness"]')).toHaveText("Not found");
      await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
      await irisComposer.press("Enter");
      await expect(irisComposer).toHaveValue("Draft the release notes");
      await expect(page.locator('[data-slot="bot-user-message"]')).toHaveCount(0);
      await chatShot(page, "notFound");
    } finally {
      await localEnv?.dispose();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
