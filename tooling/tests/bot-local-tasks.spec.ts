import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { seedPresentedTask } from "./bot-store-seed.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";

// The way to a result (the owner asks, an agent works and reports, the Bot presents) runs with real
// processes in crates/sigo/tests/integration/foreman_daemon.rs. Here two browsers show the result of
// a real Host daemon, and one of them accepts it.
test("a result is accepted in one browser and closes in the other", async ({ browser }) => {
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-bot-local-tasks-");
  const contexts = [await browser.newContext(), await browser.newContext()];
  let env: BrowserBotEnvironment | undefined;
  try {
    env = await startBrowserBotEnvironment({
      browser,
      root,
      coreSocket: join(root, "missing-core.sock"),
    });
    const owner = await env.owner();
    const created = await owner(BOT_API_PATHS.create, {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 1, tone: 1 },
    });
    const { bot } = z.object({ bot: z.object({ id: z.string() }) }).parse(await created.json());
    seedPresentedTask(join(root, "state"), {
      botId: bot.id,
      title: "Fix the login page",
      summary: "The button works in **Safari** too.",
    });

    const cards = [];
    for (const context of contexts) {
      const page = await context.newPage();
      await env.signIn(page);
      await page.goto(env.botHref(bot.id), { waitUntil: "domcontentloaded" });
      const card = page.getByRole("region", { name: "Result r1: Fix the login page" });
      await expect(card).toContainText("The button works in **Safari** too.", { timeout: 20_000 });
      await expect(card).toContainText("No repository: changes not captured");
      cards.push(card);
    }
    const [here, there] = cards;
    if (process.env.SIGO_BOTS_CAPTURE_DIR)
      await here!.page().screenshot({
        path: join(process.env.SIGO_BOTS_CAPTURE_DIR, "bot-local-task-review.png"),
      });
    await here!.getByRole("button", { name: "Accept r1" }).click();
    await expect(here!).toBeHidden({ timeout: 15_000 });
    await expect(there!).toBeHidden({ timeout: 15_000 });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    await env?.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
