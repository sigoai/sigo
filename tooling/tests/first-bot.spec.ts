import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { installScriptedCodingAgent } from "./fake-coding-agent.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";
import { openBots, sidebarOf } from "./web-shell-page.ts";

// SIGO-1424, ADR-0118: a computer without a Bot shows the one that the first message makes. Opening its page makes no Bot
// and starts no Bot work; the first message makes it, arrives, and is answered.

const row = (page: Page) => sidebarOf(page).locator('[data-slot="first-bot-row"]');
const field = (page: Page) => page.getByLabel("Message Nova");
const messages = (page: Page) => page.locator('[data-slot="bot-user-message"]');

const shot = (page: Page, state: string) =>
  recordDesignShot(page.locator('main[aria-label="Nova session"]'), {
    board: "DeskBotNew",
    state: { platform: "desktop", state },
    theme: "dark",
  });

test.describe("The first Bot", () => {
  test.setTimeout(120_000);

  let root: string;
  let core: Awaited<ReturnType<typeof startCore>>;
  let env: BrowserBotEnvironment | undefined;

  test.beforeEach(async () => {
    root = mkdtempSync("/tmp/sigo-first-bot-");
    core = await startCore(join(root, "core"), "first-bot");
  });

  test.afterEach(async () => {
    await cleanUp(
      () => env?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
    env = undefined;
  });

  async function open(page: Page, environment: BrowserBotEnvironment) {
    await page.emulateMedia({ colorScheme: "dark" });
    await environment.signIn(page);
    await page.goto(environment.href, { waitUntil: "domcontentloaded" });
    await openBots(page);
    await row(page).click({ timeout: 20_000 });
    await expect(page.getByRole("heading", { name: "What should Nova do?" })).toBeVisible();
  }

  async function botNames(environment: BrowserBotEnvironment) {
    const owner = await environment.owner();
    const answer = await (await owner(BOT_API_PATHS.list, {})).json();
    return z.object({ bots: z.array(z.object({ id: z.string(), name: z.string() })) }).parse(answer)
      .bots;
  }

  /** Bot work runs in a child process of the Host daemon, which also makes the Bots database. */
  function expectNoBotWork(daemon: number | undefined) {
    const children = execFileSync("ps", ["-axo", "ppid=,command="], { encoding: "utf8" })
      .split("\n")
      .filter((line) => line.trim().startsWith(`${daemon} `));
    expect(children.filter((line) => line.includes("--internal-runtime"))).toEqual([]);
    expect(existsSync(join(root, "state", "bots.sqlite"))).toBe(false);
  }

  test("opening its page makes nothing, the first message makes it, and deleting it brings it back", async ({
    browser,
    page,
  }) => {
    installScriptedCodingAgent(root);
    env = await startBrowserBotEnvironment({ browser, root, coreSocket: core.socketPath });
    await open(page, env);
    await expect(row(page)).toHaveAttribute("aria-current", "page");
    await expect(page.locator('[data-slot="bot-model-fix-card"]')).toHaveCount(0);
    await page.getByRole("button", { name: "Watch Sentry and fix new errors" }).click();
    await expect(field(page)).toHaveValue("Watch Sentry and fix new errors");
    await field(page).fill("");
    await shot(page, "first");
    expectNoBotWork(env.linked.hostDaemon.pid);
    expect(await botNames(env)).toEqual([]);

    await field(page).fill("Hello from the first page");
    await field(page).press("Enter");
    await expect(page).toHaveURL(/\/bots\/bot_[a-f0-9]+/, { timeout: 30_000 });
    await expect(messages(page)).toHaveText(["Hello from the first page"]);
    await expect(page.locator('[data-slot="bot-session-card"]')).toContainText(
      /Nova received: "Hello from the first page"/,
      { timeout: 30_000 },
    );
    const [bot, ...others] = await botNames(env);
    expect([bot?.name, others]).toEqual(["Nova", []]);

    const owner = await env.owner();
    expect((await owner(BOT_API_PATHS.delete, { botId: bot?.id })).status).toBe(200);
    await page.goto(env.href, { waitUntil: "domcontentloaded" });
    await openBots(page);
    await row(page).click({ timeout: 20_000 });
    await expect(page.getByRole("heading", { name: "What should Nova do?" })).toBeVisible();
    await expect(field(page)).toHaveValue("");
    expect(await botNames(env)).toEqual([]);
  });

  test("without a model it says what is missing, and goes on once one is there", async ({
    browser,
    page,
  }) => {
    // The login shell of the Host daemon finds no agent of this machine.
    const bin = join(root, "bin");
    mkdirSync(bin);
    for (const profile of [".zprofile", ".bash_profile", ".profile"])
      writeFileSync(join(root, profile), `export PATH="${bin}:/usr/bin:/bin"\n`);
    env = await startBrowserBotEnvironment({ browser, root, coreSocket: core.socketPath });
    await open(page, env);

    const card = page.locator('[data-slot="bot-model-fix-card"]');
    await expect(card).toContainText("Nova needs a model", { timeout: 20_000 });
    await shot(page, "firstNoModel");
    await field(page).fill("Hello");
    await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
    await field(page).press("Enter");
    await expect(field(page)).toHaveValue("Hello");
    expect(await botNames(env)).toEqual([]);

    await card.getByRole("button", { name: "Choose a model" }).click();
    const dialog = page.locator('[data-slot="add-provider-dialog"]');
    await expect(dialog).toContainText("Codex");
    installScriptedCodingAgent(root);
    await dialog.getByRole("button", { name: "Close" }).click();
    // Coming back to the page looks again.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(card).toHaveCount(0, { timeout: 20_000 });
    await expect(field(page)).toHaveValue("Hello");
    await field(page).press("Enter");
    await expect(messages(page)).toHaveText(["Hello"], { timeout: 30_000 });
    expect((await botNames(env)).map(({ name }) => name)).toEqual(["Nova"]);
  });

  test("two devices that send at once reach one Bot, which keeps both messages", async ({
    browser,
    page,
  }) => {
    installScriptedCodingAgent(root);
    env = await startBrowserBotEnvironment({ browser, root, coreSocket: core.socketPath });
    const context = await browser.newContext({ reducedMotion: "reduce" });
    try {
      const other = await context.newPage();
      await open(page, env);
      await open(other, env);
      await field(page).fill("From the first device");
      await field(other).fill("From the second device");
      await Promise.all([field(page).press("Enter"), field(other).press("Enter")]);
      for (const device of [page, other]) {
        await expect(device).toHaveURL(/\/bots\/bot_[a-f0-9]+/, { timeout: 30_000 });
        await expect(messages(device).filter({ hasText: "From the first device" })).toHaveCount(1);
        await expect(messages(device).filter({ hasText: "From the second device" })).toHaveCount(1);
      }
      expect(await botNames(env)).toHaveLength(1);
    } finally {
      await context.close();
    }
  });
});
