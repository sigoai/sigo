import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { z } from "zod";

import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { startFakeModelProvider, type FakeModelProvider } from "./fake-model-provider.ts";
import type { LocalOwnerFetch } from "./local-environment.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";

// What becomes of a message to a Bot (SIGO-1578, decision 0272), with a real Host daemon behind the Relay. The browser
// can lose the answers of the computer while the computer still gets what was sent.

const API_KEY = "sk-ant-e2e-message-delivery";
/** What a person may wait for their own words. */
const AT_ONCE_MS = 100;

let root: string;
let core: Awaited<ReturnType<typeof startCore>>;
let model: FakeModelProvider;
let env: BrowserBotEnvironment;
let owner: LocalOwnerFetch;

const field = (page: Page) => page.getByLabel("Message Iris");
const mine = (page: Page) => page.locator('[data-slot="bot-user-message"]');
const line = (page: Page) => page.locator('[data-slot="bot-message-line"]');
const kept = (page: Page) =>
  page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes("bot-outgoing")));

async function newBot() {
  const created = await owner(BOT_API_PATHS.create, {
    name: "Iris",
    preset: "blank",
    avatar: { seed: 1, tone: 1 },
  });
  const { bot } = z
    .object({ bot: z.object({ id: z.string(), ownerConversationId: z.string() }) })
    .parse(await created.json());
  await owner("/api/models/credentials/connect", {
    botId: bot.id,
    provider: "anthropic",
    modelId: "claude-haiku-4-5",
    apiKey: API_KEY,
  });
  return {
    href: env.botHref(bot.id),
    /** What the computer itself holds of the owner. */
    async asked() {
      const read = await owner(BOT_API_PATHS.conversation, {
        botId: bot.id,
        conversationId: bot.ownerConversationId,
      });
      const { items } = z
        .object({ items: z.array(z.object({ kind: z.string(), text: z.string().optional() })) })
        .parse(await read.json());
      return items.flatMap(({ kind, text }) => (kind === "user_message" ? [text] : []));
    },
  };
}

/** Holds back what the computer says to the browser, until it is let go or the connection ends. */
async function connection(page: Page) {
  let deaf = false;
  const open = new Set<WebSocketRoute>();
  await page.routeWebSocket(/./, (browser) => {
    const computer = browser.connectToServer();
    open.add(browser);
    computer.onMessage((message) => {
      if (!deaf) browser.send(message);
    });
  });
  return {
    loseAnswers: () => void (deaf = true),
    async restore() {
      deaf = false;
      // What was lost cannot be made up for, so the browser connects again, as after a real loss.
      await Promise.all([...open].map((socket) => socket.close().catch(() => undefined)));
      open.clear();
    },
  };
}

async function ready(page: Page, href: string) {
  await page.goto(href, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("main", { name: "Iris session" })).toBeVisible({ timeout: 20_000 });
}

async function write(page: Page, text: string) {
  await field(page).fill(text);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled({
    timeout: 20_000,
  });
  await field(page).press("Enter");
}

test.describe("A message to a Bot", () => {
  test.setTimeout(150_000);

  test.beforeAll(async ({ browser }) => {
    root = mkdtempSync("/tmp/sigo-bot-delivery-");
    core = await startCore(join(root, "core"), "bot-delivery");
    model = await startFakeModelProvider({ validApiKeys: [API_KEY], replyText: "Noted." });
    env = await startBrowserBotEnvironment({
      browser,
      root,
      coreSocket: core.socketPath,
      env: {
        SIGO_TEST_MODE: "1",
        SIGO_MODEL_PROVIDER_BASE_URLS: JSON.stringify({ anthropic: model.baseUrl }),
      },
    });
    owner = await env.owner();
  });

  test.afterAll(async () => {
    await cleanUp(
      () => env?.dispose(),
      () => core?.stop(),
      () => model?.close(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  });

  test("its words are drawn at once after the press, also while the computer says nothing", async ({
    page,
  }, info) => {
    await env.signIn(page);
    const bot = await newBot();
    const link = await connection(page);
    await ready(page, bot.href);
    await write(page, "Warm up");
    await expect(page.locator('[data-slot="bot-assistant-message"]')).toHaveText("Noted.");
    link.loseAnswers();

    // From the key press to the frame after the one in which the bubble was drawn.
    await page.evaluate(() => {
      const drawn: number[] = [];
      Object.assign(window, { drawn });
      document.addEventListener(
        "keydown",
        (event) => {
          if (event.key !== "Enter") return;
          const pressed = performance.now();
          const before = document.querySelectorAll('[data-slot="bot-user-message"]').length;
          const look = () => {
            if (document.querySelectorAll('[data-slot="bot-user-message"]').length === before)
              return requestAnimationFrame(look);
            return requestAnimationFrame(() => drawn.push(performance.now() - pressed));
          };
          requestAnimationFrame(look);
        },
        true,
      );
    });
    for (let round = 1; round <= 20; round += 1) {
      await write(page, `Message ${String(round)}`);
      await expect(mine(page)).toHaveCount(round + 1);
    }
    const drawn = z
      .array(z.number())
      .parse(await page.evaluate(() => Reflect.get(window, "drawn")));
    expect(drawn).toHaveLength(20);
    const sorted = drawn.toSorted((a, b) => a - b);
    await info.attach("press-to-drawn.json", {
      body: JSON.stringify({ median: sorted[10], slowest: sorted.at(-1), drawn }),
      contentType: "application/json",
    });
    console.log(
      `press to drawn: median ${sorted[10]?.toFixed(1)} ms, slowest ${sorted.at(-1)?.toFixed(1)} ms`,
    );
    expect(sorted.at(-1)).toBeLessThan(AT_ONCE_MS);
  });

  test("a message whose answer was lost says what it waits for, and is one message in the end", async ({
    page,
  }) => {
    await env.signIn(page);
    const bot = await newBot();
    const link = await connection(page);
    await ready(page, bot.href);
    await write(page, "First question");
    await expect(page.locator('[data-slot="bot-assistant-message"]')).toHaveText("Noted.");
    await expect.poll(() => kept(page)).toEqual([]);

    link.loseAnswers();
    await write(page, "Write the release notes.");
    await expect(mine(page)).toHaveCount(2);
    await expect(mine(page).last()).toHaveAttribute("data-with-bot", "true");
    await expect(line(page)).toHaveCount(0);
    // The computer has it, and the browser does not know.
    await expect.poll(() => bot.asked()).toEqual(["First question", "Write the release notes."]);
    await expect(line(page)).toHaveText(/^Waits for .+\.$/, { timeout: 5_000 });
    await expect(mine(page).last()).toHaveAttribute("data-with-bot", "false");
    await expect(line(page)).toContainText("Not sent.", { timeout: 40_000 });
    await expect(line(page).getByRole("button", { name: "Edit" })).toHaveCount(0);

    // The same message goes again, and nothing stands there twice.
    await line(page).getByRole("button", { name: "Try again" }).click();
    await link.restore();
    await expect(line(page)).toHaveCount(0, { timeout: 60_000 });
    await expect.poll(() => kept(page), { timeout: 60_000 }).toEqual([]);
    await expect(mine(page)).toHaveText(["First question", "Write the release notes."]);
    expect(await bot.asked()).toEqual(["First question", "Write the release notes."]);
  });

  test("a page that is reloaded before the answer shows what became of its message", async ({
    page,
  }) => {
    await env.signIn(page);
    const bot = await newBot();
    const link = await connection(page);
    await ready(page, bot.href);
    await write(page, "First question");
    await expect(page.locator('[data-slot="bot-assistant-message"]')).toHaveText("Noted.");
    link.loseAnswers();
    await write(page, "Write the release notes.");
    await expect(mine(page)).toHaveCount(2);
    await expect.poll(() => bot.asked()).toHaveLength(2);
    expect(await kept(page)).toHaveLength(1);

    await link.restore();
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(mine(page)).toHaveText(["First question", "Write the release notes."], {
      timeout: 20_000,
    });
    await expect.poll(() => kept(page), { timeout: 20_000 }).toEqual([]);
    await expect(line(page)).toHaveCount(0);
    expect(await bot.asked()).toHaveLength(2);
  });
});
