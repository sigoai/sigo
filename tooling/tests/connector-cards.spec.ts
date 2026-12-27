import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import {
  createBotResponseSchema,
  getBotResponseSchema,
} from "../../contexts/bots/src/contract.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import {
  connectorServerEnv,
  startFakeConnectorService,
  type FakeConnectorService,
} from "./fake-connector-service.ts";

/** Presses `button`, and allows Sigo on the page of the service that opens. */
async function allowAfter(page: Page, button: string): Promise<void> {
  const opened = page.waitForEvent("popup");
  await page.locator('[data-slot="connector-card"]').getByRole("button", { name: button }).click();
  const consent = await opened;
  await expect(page.getByText(/^Waiting for Linear… Finish the sign-in/)).toBeVisible();
  await consent.getByRole("link", { name: "Allow" }).click({ timeout: 20_000 });
}

test("a Bot asks for a service once, and goes on by itself when it works (SIGO-1363)", async ({
  browser,
  page,
}) => {
  test.setTimeout(150_000);
  const root = mkdtempSync("/tmp/sigo-connector-cards-");
  let linear: FakeConnectorService | undefined;
  let environment: BrowserBotEnvironment | undefined;
  try {
    linear = await startFakeConnectorService({
      signIn: "oauth",
      tools: [{ name: "list_issues", readOnly: true, reply: "PAY-7 is open" }],
    });
    environment = await startBrowserBotEnvironment({
      browser,
      root,
      coreSocket: join(root, "absent-core.sock"),
      env: connectorServerEnv({ linear }),
      scriptedCodingAgent: true,
    });
    const owner = await environment.owner();
    const createBot = async (name: string) => {
      const created = await owner("/api/bots/create", {
        name,
        preset: "blank",
        avatar: { seed: 5, tone: 5 },
      });
      return createBotResponseSchema.parse(await created.json()).bot.id;
    };
    const irisId = await createBot("Iris");
    const novaId = await createBot("Nova");
    const needsYou = async (botId: string) => {
      const read = await owner("/api/bots/get", { botId });
      return getBotResponseSchema.parse(await read.json()).bot.needsYouCount;
    };
    const composer = page.getByLabel(/^Message (Iris|Nova)/);
    const say = async (text: string) => {
      await composer.fill(text);
      // It sends nothing until the computer is reached.
      const send = page.getByRole("button", { name: "Send", exact: true });
      await expect(send).toBeEnabled({ timeout: 30_000 });
      await send.click();
    };
    const card = page.locator('[data-slot="connector-card"]');
    const lines = page.locator('[data-slot="connector-card-line"]');

    await page.setViewportSize({ width: 1280, height: 1440 });
    await environment.signIn(page);
    await page.goto(environment.botHref(irisId), { waitUntil: "domcontentloaded" });

    // Nobody is signed in to Linear on this computer.
    await say("connect linear");
    await expect(card.getByRole("heading", { name: "Connect Linear for Iris?" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(card).toContainText("Iris needs it to look at your issues.");
    expect(await needsYou(irisId)).toBe(1);
    await allowAfter(page, "Connect");
    await expect(lines).toContainText("Connected", { timeout: 20_000 });
    await expect(page.getByText(/About the service: The owner connected Linear/)).toBeVisible({
      timeout: 20_000,
    });
    expect(await needsYou(irisId)).toBe(0);

    // The service ends the sign-in. The card outlives a reload, and the call runs once after it.
    linear.signIn?.endSignIns();
    await say("list the issues in linear");
    const again = card.getByRole("heading", { name: "Linear needs you to sign in again" });
    await expect(again).toBeVisible({ timeout: 30_000 });
    expect(await needsYou(irisId)).toBe(1);
    expect(linear.calls).toEqual([]);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(again).toBeVisible({ timeout: 15_000 });
    await allowAfter(page, "Reconnect");
    await expect(lines.last()).toContainText("Signed in again", { timeout: 20_000 });
    await expect(page.getByText(/PAY-7 is open/)).toBeVisible({ timeout: 20_000 });
    expect(linear.calls).toEqual(["list_issues"]);
    expect(await needsYou(irisId)).toBe(0);

    // Another Bot is only allowed to use it. Not now lets it go on without.
    await page.goto(environment.botHref(novaId), { waitUntil: "domcontentloaded" });
    await say("connect linear");
    await expect(card.getByRole("heading", { name: "Turn on Linear for Nova?" })).toBeVisible({
      timeout: 30_000,
    });
    await card.getByRole("button", { name: "Not now" }).click();
    await expect(lines).toContainText("Not now", { timeout: 15_000 });
    await expect(page.getByText(/does not want to connect Linear now/)).toBeVisible({
      timeout: 20_000,
    });

    await say("connect linear");
    await card.getByRole("button", { name: "Turn on" }).click({ timeout: 30_000 });
    await expect(lines.last()).toContainText("Turned on", { timeout: 15_000 });
    await expect(page.getByText(/The owner connected Linear/)).toBeVisible({ timeout: 20_000 });
    expect(page.context().pages()).toHaveLength(1);
  } finally {
    await environment?.dispose();
    await linear?.close();
    rmSync(root, { recursive: true, force: true });
  }
});
