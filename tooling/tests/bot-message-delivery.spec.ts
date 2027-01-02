import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { startFakeModelProvider, type FakeModelProvider } from "./fake-model-provider.ts";
import type { LocalOwnerFetch } from "./local-environment.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";

// What becomes of a message to a Bot (SIGO-1578, decision 0277), with a real Host daemon behind the Relay. The browser
// can lose the answers of the computer while the computer still gets what was sent.

const API_KEY = "sk-ant-e2e-message-delivery";
const MODEL = { provider: "anthropic", modelId: "claude-haiku-4-5" } as const;
/** What a person may wait for their own words. */
const AT_ONCE_MS = 100;

let root: string;
let core: Awaited<ReturnType<typeof startCore>>;
let model: FakeModelProvider;
let env: BrowserBotEnvironment;
let owner: LocalOwnerFetch;

const field = (page: Page) => page.getByLabel("Message Iris");
const mine = (page: Page) => page.locator('[data-slot="bot-user-message"]');
const said = (page: Page) => page.locator('[data-slot="bot-assistant-message"]');
const line = (page: Page) => page.locator('[data-slot="bot-message-line"]');
const kept = (page: Page) =>
  page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes("bot-outgoing")));

async function credentials() {
  const overview: unknown = await (await owner("/api/models/overview", {})).json();
  return z.object({ credentials: z.array(z.object({ id: z.string() })) }).parse(overview)
    .credentials;
}

async function newBot() {
  const created = await owner(BOT_API_PATHS.create, {
    name: "Iris",
    preset: "blank",
    avatar: { seed: 1, tone: 1 },
  });
  const { bot } = z
    .object({ bot: z.object({ id: z.string(), ownerConversationId: z.string() }) })
    .parse(await created.json());
  // A computer holds one credential for a provider: the first Bot connects it, and the others use it.
  const [known] = await credentials();
  const answered = known
    ? await owner("/api/models/slots/update", {
        botId: bot.id,
        brain: { mode: "byok_api", ...MODEL, credentialId: known.id },
      })
    : await owner("/api/models/credentials/connect", {
        botId: bot.id,
        ...MODEL,
        apiKey: API_KEY,
      });
  expect(answered.ok).toBe(true);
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

/** Runs in the worker that talks to the computer, before it opens its first connection. */
const DEAF_CHANNEL = `
{
  const open = new Set();
  let deaf = false;
  const Original = self.WebSocket;
  self.WebSocket = class extends Original {
    constructor(...args) {
      super(...args);
      open.add(this);
      // The first listener, so nobody after it hears what is lost.
      this.addEventListener("message", (event) => {
        if (!deaf) return;
        lost.postMessage("lost");
        event.stopImmediatePropagation();
      });
    }
  };
  const lost = new BroadcastChannel("e2e-lost");
  new BroadcastChannel("e2e-deaf").onmessage = ({ data }) => {
    deaf = data;
    // What was lost cannot be made up for, so the browser connects again, as after a real loss.
    if (!deaf) for (const socket of open) socket.close();
    if (!deaf) open.clear();
  };
}
`;

/** Loses what the computer says to the browser, while the computer still gets what the browser sends. */
async function connection(page: Page) {
  await page.addInitScript((deafChannel) => {
    // The app takes a dedicated worker where there is no shared one, and only that one can be started differently.
    Reflect.deleteProperty(window, "SharedWorker");
    const Original = window.Worker;
    window.Worker = class extends Original {
      constructor(url: string | URL, options?: WorkerOptions) {
        const script = `import ${JSON.stringify(String(url))};\n${deafChannel}`;
        const channel = String(url).includes("channel.worker");
        super(
          channel ? URL.createObjectURL(new Blob([script], { type: "text/javascript" })) : url,
          options,
        );
      }
    };
  }, DEAF_CHANNEL);
  const tell = (deaf: boolean) =>
    page.evaluate((value) => {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- A BroadcastChannel has no target origin.
      new BroadcastChannel("e2e-deaf").postMessage(value);
    }, deaf);
  return {
    async loseAnswers() {
      await page.evaluate(() => {
        new BroadcastChannel("e2e-lost").addEventListener("message", () =>
          Reflect.set(window, "answersLost", true),
        );
      });
      await tell(true);
    },
    /** Something that the computer said did not arrive. */
    lost: () =>
      expect.poll(() => page.evaluate(() => Reflect.get(window, "answersLost"))).toBe(true),
    restore: () => tell(false),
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
  // The policy of the page allows no worker from a script of this spec.
  test.use({ bypassCSP: true });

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
    await expect(said(page).last()).toHaveText("Noted.", { timeout: 20_000 });
    await link.loseAnswers();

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
    const times = async () =>
      z.array(z.number()).parse(await page.evaluate(() => Reflect.get(window, "drawn")));
    await expect.poll(async () => (await times()).length).toBe(20);
    const drawn = await times();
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
    await expect(said(page).last()).toHaveText("Noted.", { timeout: 20_000 });
    await expect.poll(() => kept(page)).toEqual([]);

    await link.loseAnswers();
    await write(page, "Write the release notes.");
    await expect(mine(page)).toHaveCount(2);
    await expect(mine(page).last()).toHaveAttribute("data-with-bot", "true");
    await expect(line(page)).toHaveCount(0);
    // The computer has it, and the browser does not know.
    await expect.poll(() => bot.asked()).toEqual(["First question", "Write the release notes."]);
    // It may have arrived, so it can neither be changed nor canceled.
    await expect(line(page)).toHaveText(
      /^Waits for .+\. Kept in this browser and sent while Sigo is open\.$/,
      { timeout: 5_000 },
    );
    await expect(mine(page).last()).toHaveAttribute("data-with-bot", "false");

    // Nobody presses anything, and nothing stands there twice.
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
    await expect(said(page).last()).toHaveText("Noted.", { timeout: 20_000 });
    await link.loseAnswers();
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

  test("messages to a computer that is off go in order once it is back, also from two tabs", async ({
    page,
    context,
  }) => {
    await env.signIn(page);
    const bot = await newBot();
    await ready(page, bot.href);
    await write(page, "First question");
    await expect(said(page).last()).toHaveText("Noted.", { timeout: 20_000 });
    const other = await context.newPage();
    await ready(other, bot.href);
    await expect(mine(other)).toHaveCount(1);

    await env.linked.hostDaemon.stop();
    const note = page.locator('[data-slot="message-composer-note"]');
    await expect(note).toContainText("is offline. What you send waits in this browser.", {
      timeout: 60_000,
    });
    await write(page, "One");
    await expect(line(page)).toHaveText(/^Waits for .+EditCancel$/);
    await expect(note).toHaveCount(0);
    await write(page, "Two");
    await write(page, "Three");
    await expect(line(page)).toHaveCount(1);
    await expect(mine(other)).toHaveText(["First question", "One", "Two", "Three"]);
    await write(other, "Four");
    await expect(mine(page)).toHaveCount(5);

    // An earlier one has its actions at its side.
    const two = page.locator('[data-slot="bot-message-beside"]').nth(1);
    await mine(page).filter({ hasText: "Two" }).hover();
    await two.getByRole("button", { name: "Edit" }).click();
    await expect(field(page)).toHaveValue("Two");
    await write(page, "Two, but shorter");
    await mine(page).filter({ hasText: "Three" }).hover();
    await page
      .locator('[data-slot="bot-message-beside"]')
      .nth(2)
      .getByRole("button", { name: "Cancel" })
      .click();
    await expect(page.getByText("Canceled")).toBeVisible();

    await env.linked.restartHostDaemon();
    const all = ["First question", "One", "Two, but shorter", "Four"];
    await expect.poll(() => bot.asked(), { timeout: 90_000 }).toEqual(all);
    await expect(mine(page)).toHaveText(all);
    await expect(mine(other)).toHaveText(all);
    // Only what was canceled is left, and it can be taken back until the next message.
    await expect(line(page)).toHaveText("CanceledUndo");
    await write(page, "Five");
    await expect.poll(() => bot.asked(), { timeout: 30_000 }).toEqual([...all, "Five"]);
    await expect(line(page)).toHaveCount(0);
    await expect.poll(() => kept(page), { timeout: 30_000 }).toEqual([]);
  });

  test("a message outlives its tab, and an old one asks before it goes", async ({
    page,
    context,
  }) => {
    await env.signIn(page);
    const bot = await newBot();
    await ready(page, bot.href);
    await write(page, "First question");
    await expect(said(page).last()).toHaveText("Noted.", { timeout: 20_000 });
    await env.linked.hostDaemon.stop();
    await expect(page.locator('[data-slot="message-composer-note"]')).toContainText("is offline", {
      timeout: 60_000,
    });
    await write(page, "Write the release notes.");
    await expect(line(page)).toContainText("Kept in this browser");
    // The same message, as if it had been written seven hours ago.
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage).filter((each) => each.includes("bot-outgoing"))) {
        const stored = localStorage.getItem(key) ?? "";
        localStorage.setItem(
          key,
          stored.replace(
            /"wantedAt":(\d+)/,
            (_all, at) => `"wantedAt":${Number(at) - 7 * 3_600_000}`,
          ),
        );
      }
    });
    await page.close();

    await env.linked.restartHostDaemon();
    const again = await context.newPage();
    await ready(again, bot.href);
    const question = again.getByRole("status", { name: "Do you still need this answered?" });
    await expect(question).toContainText(
      /Your message waited 7 hours for .+, which is back now\./,
      {
        timeout: 60_000,
      },
    );
    expect(await bot.asked()).toEqual(["First question"]);
    await question.getByRole("button", { name: "Answer it" }).click();
    await expect
      .poll(() => bot.asked(), { timeout: 30_000 })
      .toEqual(["First question", "Write the release notes."]);
    await expect(question).toHaveCount(0);
    await expect.poll(() => kept(again)).toEqual([]);
  });
});
