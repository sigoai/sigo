import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import {
  startFakeModelProvider,
  type AnthropicReply,
  type FakeModelProvider,
} from "./fake-model-provider.ts";
import type { LocalOwnerFetch } from "./local-environment.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";

// What the owner says while the Bot works (SIGO-1580, decision 0272), with a real Host daemon behind the Relay and a
// model whose answers this spec writes word by word.

const API_KEY = "sk-ant-e2e-message-during-turn";
const MODEL = { provider: "anthropic", modelId: "claude-haiku-4-5" } as const;

let root: string;
let core: Awaited<ReturnType<typeof startCore>>;
let model: FakeModelProvider;
let env: BrowserBotEnvironment;
let owner: LocalOwnerFetch;
/** The answers that the model was asked for, oldest first. */
const replies: { readonly reply: AnthropicReply; readonly body: string }[] = [];

const mine = (page: Page) => page.locator('[data-slot="bot-user-message"]');
const line = (page: Page) => page.locator('[data-slot="bot-message-line"]');

async function openBot(page: Page) {
  await env.signIn(page);
  const created = await owner(BOT_API_PATHS.create, {
    name: "Iris",
    preset: "blank",
    avatar: { seed: 1, tone: 1 },
  });
  const { bot } = z.object({ bot: z.object({ id: z.string() }) }).parse(await created.json());
  const overview = z
    .object({ credentials: z.array(z.object({ id: z.string() })) })
    .parse(await (await owner("/api/models/overview", {})).json());
  const [known] = overview.credentials;
  const answered = known
    ? await owner("/api/models/slots/update", {
        botId: bot.id,
        brain: { mode: "byok_api", ...MODEL, credentialId: known.id },
      })
    : await owner("/api/models/credentials/connect", { botId: bot.id, ...MODEL, apiKey: API_KEY });
  expect(answered.ok).toBe(true);
  await page.goto(env.botHref(bot.id), { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("main", { name: "Iris session" })).toBeVisible({ timeout: 20_000 });
}

async function write(page: Page, text: string) {
  const field = page.getByLabel("Message Iris");
  await field.fill(text);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled({
    timeout: 20_000,
  });
  await field.press("Enter");
}

/** The answer number `count` that the model is asked for, counted from `before`. */
async function asked(before: number, count: number) {
  await expect.poll(() => replies.length, { timeout: 20_000 }).toBe(before + count);
  const last = replies.at(-1);
  if (!last) throw new Error("The model was not asked.");
  return last;
}

/** What stands in the conversation from top to bottom, without what a new Bot says first. */
async function texts(page: Page, words: readonly string[]) {
  const all = await page.locator('[data-slot="bot-timeline-scroll"]').innerText();
  return words.toSorted((a, b) => all.indexOf(a) - all.indexOf(b)).filter((w) => all.includes(w));
}

test.describe("A message during a turn", () => {
  test.setTimeout(150_000);

  test.beforeAll(async ({ browser }) => {
    root = mkdtempSync("/tmp/sigo-bot-during-");
    core = await startCore(join(root, "core"), "bot-during");
    model = await startFakeModelProvider({
      validApiKeys: [API_KEY],
      onAnthropicReply: (reply, body) => {
        if (reply.streaming) replies.push({ reply, body: JSON.stringify(body) });
        else {
          reply.send("Ready.");
          reply.finish();
        }
      },
    });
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

  test("an answer that is being written stays, and what came during it is answered next", async ({
    page,
  }) => {
    await openBot(page);
    const before = replies.length;
    await write(page, "Tell me a story.");
    const story = await asked(before, 1);
    story.reply.send("Once upon a time");
    await expect(page.getByText("Once upon a time")).toBeVisible();

    await write(page, "A short one.");
    await write(page, "And a funny one.");
    await expect(line(page)).toHaveText("Iris answers this nextEditCancel");
    await expect(mine(page).nth(1)).toHaveAttribute("data-with-bot", "false");
    await expect(mine(page).nth(2)).toHaveAttribute("data-with-bot", "false");
    const order = ["Tell me a story.", "Once upon a time", "A short one.", "And a funny one."];
    expect(await texts(page, order)).toEqual(order);

    story.reply.send(" there was a fox.");
    story.reply.finish();
    const next = await asked(before, 2);
    expect(next.body).toContain("A short one.");
    await expect(line(page)).toHaveCount(0);
    await expect(mine(page).nth(2)).toHaveAttribute("data-with-bot", "true");
    next.reply.send("A fox fell in a pond.");
    next.reply.finish();
    await expect(page.getByText("A fox fell in a pond.")).toBeVisible();
    await expect(page.getByText("Once upon a time there was a fox.")).toHaveCount(1);
    expect(await texts(page, [...order, "A fox fell"])).toEqual([...order, "A fox fell"]);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByText("A fox fell in a pond.")).toBeVisible({ timeout: 20_000 });
    expect(await texts(page, [...order, "A fox fell"])).toEqual([...order, "A fox fell"]);
  });

  test("what comes next can be changed and taken back while the answer is written", async ({
    page,
  }) => {
    await openBot(page);
    const before = replies.length;
    await write(page, "Tell me a story.");
    const story = await asked(before, 1);
    story.reply.send("Once upon a time");
    await expect(page.getByText("Once upon a time")).toBeVisible();
    await write(page, "A short one.");
    await line(page).getByRole("button", { name: "Edit" }).click();
    await expect(page.getByLabel("Message Iris")).toHaveValue("A short one.");
    await write(page, "A long one.");
    await expect(mine(page)).toHaveText(["Tell me a story.", "A long one."]);
    await write(page, "With a dog.");
    await expect(mine(page)).toHaveCount(3);
    await line(page).getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByText("Canceled", { exact: true })).toBeVisible();

    story.reply.finish();
    const next = await asked(before, 2);
    expect(next.body).toContain("A long one.");
    expect(next.body).not.toContain("A short one.");
    expect(next.body).not.toContain("With a dog.");
    next.reply.send("It was a long winter.");
    next.reply.finish();
    await expect(page.getByText("It was a long winter.")).toBeVisible();
    expect(replies).toHaveLength(before + 2);
  });

  test("a message that goes into the work says Seen until the next word", async ({ page }) => {
    await openBot(page);
    const before = replies.length;
    await write(page, "Which Routines do I have?");
    const looks = await asked(before, 1);
    await write(page, "Only the paused ones.");
    await expect(mine(page)).toHaveCount(2);
    await expect.poll(() => page.locator('[data-slot="bot-user-message"]').count()).toBe(2);
    await expect(line(page)).toHaveCount(0);
    // The computer has it before the tool runs.
    await page.waitForTimeout(500);
    looks.reply.call("list_routines", {});
    const answer = await asked(before, 2);
    expect(answer.body).toContain("Only the paused ones.");
    await expect(line(page)).toHaveText("Seen");
    answer.reply.send("None is paused.");
    await expect(line(page)).toHaveCount(0);
    answer.reply.finish();
    await expect(page.getByText("None is paused.")).toBeVisible();
    expect(replies).toHaveLength(before + 2);
  });
});
