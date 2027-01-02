import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";

// SIGO-638: a Bot whose model is not Ready never gets a doomed turn (ADR-0057, decision 0122).
// A fix card stands above the message field for every readiness, `No model` included, a message waits until there is a
// model (SIGO-1582, decision 0277), and New Bot shows the coding plan Host daemon picks automatically.

const chatShot = (page: Page, state: string) =>
  recordDesignShot(page.locator('main[aria-label$=" session"]'), {
    board: "DeskBotChat",
    state: { platform: "web", panel: "closed", state },
    theme: "dark",
  });

const newBotShot = (page: Page, state: string) =>
  recordDesignShot(page.locator('[data-slot="new-bot-dialog"]'), {
    board: "DeskBotNew",
    state: { platform: "desktop", state },
    theme: "dark",
  });

test.describe("Bot model fix card and auto-picked model (SIGO-638)", () => {
  test.setTimeout(90_000);

  test("a Bot without a ready model shows its fix instead of sending, and New Bot picks a ready coding plan", async ({
    browser,
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-model-fix-e2e-");
    const fakeBin = join(root, "fake-bin");
    mkdirSync(fakeBin, { recursive: true });
    // Host daemon's HOME is `root`; each login shell finds no real agent of this machine, only `fakeBin`, where the
    // test installs and removes a stand-in Codex.
    for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
      writeFileSync(join(root, profile), `export PATH="${fakeBin}:/usr/bin:/bin"\n`);
    }
    const codexShim = join(fakeBin, "codex");

    const core = await startCore(join(root, "core"), "model-fix-e2e");
    let localEnv: BrowserBotEnvironment | undefined;

    try {
      localEnv = await startBrowserBotEnvironment({ browser, root, coreSocket: core.socketPath });
      await page.emulateMedia({ colorScheme: "dark" });
      await localEnv.signIn(page);
      const owner = await localEnv.owner();
      await page.goto(localEnv.href, { waitUntil: "domcontentloaded" });

      // 1. Host daemon looked and found no agent: New Bot has no model to offer and says what that means, and Create
      // still works.
      expect((await owner("/api/models/cli/detect")).status).toBe(200);
      const sidebar = page.getByRole("complementary", { name: "Sidebar" });
      await sidebar.locator('[data-slot="bots-empty-new"]').click();
      const dialog = page.locator('[data-slot="new-bot-dialog"]');
      const modelRow = dialog.locator('[data-slot="new-bot-model"]');
      const means = dialog.locator('[data-slot="new-bot-means"]');
      await expect(modelRow).toHaveAccessibleName("Model: nothing yet");
      await expect(modelRow).toBeDisabled();
      await expect(means).toContainText(
        "cannot answer before it has one. You can choose it later.",
      );
      await newBotShot(page, "noModel");
      await dialog.getByLabel("Name").fill("Nova");
      await dialog.getByRole("button", { name: /^Create/ }).click();
      await expect(dialog).toBeHidden();

      // 2. The new Bot shows its fix card, and a message waits for the model. The owner can change it and take it back.
      const fixCard = page.locator('[data-slot="bot-model-fix-card"]');
      await expect(fixCard).toContainText("Nova needs a model");
      const novaComposer = page.getByLabel("Message Nova");
      await novaComposer.fill("Hello");
      await chatShot(page, "noModel");
      await novaComposer.press("Enter");
      await expect(novaComposer).toHaveValue("");
      const said = page.locator('[data-slot="bot-user-message"]');
      const line = page.locator('[data-slot="bot-message-line"]');
      await expect(said).toHaveText("Hello");
      await expect(line).toContainText("Waits until Nova has a model");
      await line.getByRole("button", { name: "Edit" }).click();
      await expect(novaComposer).toHaveValue("Hello");
      await novaComposer.fill("Hello again");
      await novaComposer.press("Enter");
      await expect(said).toHaveText("Hello again");
      await line.getByRole("button", { name: "Cancel" }).click();
      await expect(line).toContainText("Canceled");
      await line.getByRole("button", { name: "Undo" }).click();
      await expect(line).toContainText("Waits until Nova has a model");
      await page.reload();
      await expect(said).toHaveText("Hello again");
      await expect(line).toContainText("Waits until Nova has a model");
      await fixCard.getByRole("button", { name: "Choose a model" }).click();
      const home = page.locator('[data-slot="bot-home-panel"]');
      await expect(home.locator('[data-slot="bot-model-settings"]')).toBeVisible();
      await home.getByRole("button", { name: "Close" }).click();

      // 3. Codex gets installed outside Sigo: the next New Bot picks it automatically.
      mkdirSync(join(root, ".codex"), { recursive: true });
      writeFileSync(
        join(root, ".codex", "models_cache.json"),
        JSON.stringify({
          models: [
            {
              slug: "gpt-a",
              display_name: "GPT A",
              visibility: "list",
              supported_reasoning_levels: [
                { effort: "low", description: "Quick" },
                { effort: "high", description: "Deep" },
              ],
            },
          ],
        }),
      );
      writeFileSync(codexShim, "#!/bin/sh\necho 'codex 0.99.0'\n", { mode: 0o755 });
      await sidebar.locator('[data-slot="bots-add-button"]').click();
      await expect(modelRow).toHaveAccessibleName("Model: Codex \u00b7 Default", {
        timeout: 20_000,
      });
      await expect(means).toContainText("on your Codex plan");
      await newBotShot(page, "ready");
      // The models of Codex stand under it, and the levels are those of the chosen model.
      await modelRow.click();
      await page.getByRole("menuitemradio", { name: "GPT A" }).click();
      await expect(modelRow).toHaveAccessibleName("Model: GPT A");
      await dialog.locator('[data-slot="new-bot-thinking"]').click();
      await page.getByRole("menuitemradio", { name: /^High/ }).click();
      await dialog.getByLabel("Name").fill("Iris");
      await dialog.getByRole("button", { name: /^Create/ }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByLabel("Message Iris")).toBeVisible();
      await expect(page.locator('[data-slot="bot-model-fix-card"]')).toHaveCount(0);
      const created = await (await owner("/api/bots", {})).json();
      const iris = (created as { bots: Array<{ id: string; name: string }> }).bots.find(
        (bot) => bot.name === "Iris",
      );
      await expect
        .poll(async () => (await owner("/api/models/overview", { botId: iris?.id })).json())
        .toMatchObject({
          botModel: { brain: { cliKind: "codex", modelId: "gpt-a", effort: "high" } },
          readiness: { state: "ready" },
        });

      // 4. Codex is uninstalled outside Sigo and discovery runs again: the fix card leads to the install steps, and a
      // message waits for them.
      const irisComposer = page.getByLabel("Message Iris");
      await irisComposer.fill("Draft the release notes");
      unlinkSync(codexShim);
      expect((await owner("/api/models/cli/detect", {})).status).toBe(200);
      await expect(fixCard).toContainText("Codex is not on this computer yet", { timeout: 20_000 });
      await expect(fixCard.getByRole("button", { name: "Install guide" })).toBeVisible();
      await chatShot(page, "notInstalled");
      await irisComposer.press("Enter");
      await expect(said).toHaveText("Draft the release notes");
      await expect(line).toContainText("Waits until Iris has a model");
    } finally {
      await localEnv?.dispose();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
