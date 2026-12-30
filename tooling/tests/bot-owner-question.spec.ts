import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createBotResponseSchema } from "../../contexts/bots/src/contract.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { cleanUp } from "./core-fixture.ts";
import { startFakeModelProvider } from "./fake-model-provider.ts";

test("a Bot continues in Main after the owner picks an option or types an answer", async ({
  browser,
  page,
}) => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-owner-question-");
  const apiKey = "sk-ant-e2e-question";
  const requests: string[] = [];
  const model = await startFakeModelProvider({
    validApiKeys: [apiKey],
    onAnthropicReply(reply, body) {
      requests.push(JSON.stringify(body));
      if (requests.length === 1) {
        reply.call("bot_ask_owner", { question: "Which project?", options: ["Atlas", "Boreal"] });
        return;
      }
      if (requests.length === 3) {
        reply.call("bot_ask_owner", { question: "Which branch?", options: ["Main", "Release"] });
        return;
      }
      reply.send(
        requests.length === 2
          ? "Choose a project."
          : requests.length === 4
            ? "Choose a branch."
            : "Ready to review.",
      );
      reply.finish();
    },
  });
  let environment: BrowserBotEnvironment | undefined;
  try {
    environment = await startBrowserBotEnvironment({
      browser,
      root,
      coreSocket: join(root, "absent-core.sock"),
      env: {
        SIGO_TEST_MODE: "1",
        SIGO_MODEL_PROVIDER_BASE_URLS: JSON.stringify({ anthropic: model.baseUrl }),
      },
    });
    const owner = await environment.owner();
    const created = await owner("/api/bots/create", {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 5, tone: 5 },
    });
    const bot = createBotResponseSchema.parse(await created.json()).bot;
    const connected = await owner("/api/models/credentials/connect", {
      botId: bot.id,
      provider: "anthropic",
      modelId: "claude-haiku-4-5",
      apiKey,
    });
    expect(connected.ok).toBe(true);
    await environment.signIn(page);
    await page.goto(environment.botHref(bot.id), { waitUntil: "domcontentloaded" });
    const composer = page.getByLabel("Message Iris");
    const card = page.locator(
      '[data-slot="bot-decision-card"][data-kind="question"][data-state="open"]',
    );
    const reply = page.locator('[data-slot="bot-assistant-message"]').last();
    await composer.fill("Review the release.");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled({
      timeout: 30_000,
    });
    await composer.press("Enter");
    await expect(reply).toContainText("Choose a project.", { timeout: 20_000 });
    await expect(card).toContainText("Which project?");
    await card.getByRole("button", { name: "Atlas" }).click();
    await expect(reply).toContainText("Choose a branch.", { timeout: 20_000 });
    expect(requests[2]).toContain("Atlas");
    await expect(card).toContainText("Which branch?");
    await composer.fill("Use the preview branch");
    await composer.press("Enter");
    await expect(reply).toContainText("Ready to review.", { timeout: 20_000 });
    expect(requests[4]).toContain("Use the preview branch");
    await expect(card).toHaveCount(0);
    expect(requests).toHaveLength(5);
  } finally {
    await cleanUp(
      () => environment?.dispose(),
      () => model.close(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
