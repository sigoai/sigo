import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createBotResponseSchema } from "../../contexts/bots/src/contract.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { startFakeModelProvider } from "./fake-model-provider.ts";

test("a Bot proposes another Bot, and Create opens it only when the owner follows the result", async ({
  browser,
  page,
}) => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-proposal-");
  const apiKey = "sk-ant-e2e-proposal";
  const requests: string[] = [];
  const model = await startFakeModelProvider({
    validApiKeys: [apiKey],
    onAnthropicReply(reply, body) {
      requests.push(JSON.stringify(body));
      if (requests.length === 1 || requests.length === 3) {
        reply.call("bot_propose_bot", {
          name: "Nova",
          summary: "Answers questions about the release.",
          responsibility:
            requests.length === 1
              ? "Explain the release."
              : "Explain the release. " + "Read the notes. ".repeat(40),
        });
        return;
      }
      reply.send("The proposal is ready.");
      reply.finish();
    },
  });
  const core = await startCore(join(root, "core"), "bot-proposal");
  let environment: BrowserBotEnvironment | undefined;
  try {
    environment = await startBrowserBotEnvironment({
      browser,
      root,
      coreSocket: core.socketPath,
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
    const card = page.getByRole("region", { name: "Create Nova?" });
    await composer.fill("Make a Bot for release questions.");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled({
      timeout: 30_000,
    });
    await composer.press("Enter");
    await expect(card).toContainText("When you message it", { timeout: 20_000 });
    await expect(card).toContainText("Explain the release.");
    await expect(card).toContainText("Computer");
    await expect(card).toContainText("Model");
    const capture = async (state: string) => {
      if (process.env.SIGO_BOTS_CAPTURE_DIR)
        await page.screenshot({
          path: join(process.env.SIGO_BOTS_CAPTURE_DIR, `bot-proposal-${state}.png`),
        });
    };
    await capture("open");
    await expect(card).not.toContainText("Uses");
    await expect(card).not.toContainText("Skills");
    await composer.fill("Have it read the notes too.");
    await composer.press("Enter");
    await expect(card).toContainText("Cut here.");
    await expect(page.getByText("Changed the proposal of Nova")).toBeVisible();
    const create = card.getByRole("button", { name: "Create", exact: true });
    await expect(create).toBeDisabled();
    await capture("long-text");
    await card.getByRole("button", { name: "Show full text" }).click();
    await expect(create).toBeEnabled();
    await card.press("Enter");
    await expect(card).toBeVisible();
    await card.press("Meta+Enter");
    const opened = page.getByRole("link", { name: /Created Nova/ });
    await expect(opened).toBeVisible();
    await capture("created");
    await expect(composer).toBeVisible();
    await opened.click();
    await expect(page.getByLabel("Message Nova")).toBeVisible();
    await expect(page.getByText("Answers questions about the release.")).toBeVisible();
    await expect(page.getByText("I start when you message me.")).toBeVisible();
    await expect(page.getByText("What should Nova do?")).toHaveCount(0);
    await capture("opened");
    expect(requests).toHaveLength(4);
  } finally {
    await cleanUp(
      () => environment?.dispose(),
      () => core.stop(),
      () => model.close(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
