import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import {
  botConversationTranscriptSchema,
  listBotConversationsResponseSchema,
  sendBotMessageResponseSchema,
} from "../../contexts/bots/src/contract.ts";
import { openBotHome } from "./bot-home.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import {
  startFakeModelProvider,
  type AnthropicReply,
  type FakeModelProvider,
} from "./fake-model-provider.ts";
import type { LocalOwnerFetch } from "./local-environment.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";

// A message of the owner that waits for a slot of its Bot (ADR-0116, decision 0277). A Bot answers in its Main
// conversation and in three others at once. The browser talks to the Rust Host daemon over the Relay, and a scripted
// model provider answers a turn only when the test says so, so a turn holds its slot until then.

const API_KEY = "sk-ant-e2e-conversation-waits";
const MODEL = { provider: "anthropic", modelId: "claude-haiku-4-5" } as const;
const WAITS = "Waits for its turn. Iris is busy in three other conversations.";

let root: string;
let core: Awaited<ReturnType<typeof startCore>>;
let model: FakeModelProvider;
let env: BrowserBotEnvironment;
let owner: LocalOwnerFetch;
/** Every call of the model, in the order it arrived. `taken` once the test answered it. */
const calls: { readonly reply: AnthropicReply; readonly body: string; taken: boolean }[] = [];

/** The turns that asked the model so far, each by the words that only its conversation holds. */
const started = (words: readonly string[]) =>
  calls.flatMap(({ body }) => words.filter((word) => body.includes(word)));

/** Answers the turn whose request holds `words`. */
async function answer(words: string, text: string) {
  const waiting = () => calls.find((call) => !call.taken && call.body.includes(words));
  await expect.poll(() => waiting() !== undefined, { timeout: 20_000 }).toBe(true);
  const call = waiting()!;
  call.taken = true;
  call.reply.send(text);
  call.reply.finish();
}

async function newBot() {
  const created = await owner(BOT_API_PATHS.create, {
    name: "Iris",
    preset: "blank",
    avatar: { seed: 1, tone: 1 },
  });
  expect(created.status).toBe(200);
  const { bot } = z
    .object({ bot: z.object({ id: z.string(), ownerConversationId: z.string() }) })
    .parse(await created.json());
  const connected = await owner("/api/models/credentials/connect", {
    botId: bot.id,
    provider: MODEL.provider,
    modelId: MODEL.modelId,
    apiKey: API_KEY,
  });
  expect(connected.ok).toBe(true);
  const send = async (conversationId: string, text: string, opensConversation = false) =>
    sendBotMessageResponseSchema.parse(
      await (
        await owner(BOT_API_PATHS.message, {
          botId: bot.id,
          conversationId,
          text,
          operationId: crypto.randomUUID(),
          opensConversation,
        })
      ).json(),
    );
  return {
    main: bot.ownerConversationId,
    href: env.botHref(bot.id),
    send,
    /** The owner starts a Side conversation from another device. */
    open: (first: string) => send(`side_${crypto.randomUUID()}`, first, true),
    transcript: async (conversationId: string) =>
      JSON.stringify(
        botConversationTranscriptSchema.parse(
          await (await owner(BOT_API_PATHS.conversation, { botId: bot.id, conversationId })).json(),
        ).items,
      ),
    list: async () =>
      listBotConversationsResponseSchema.parse(
        await (await owner(BOT_API_PATHS.conversations, { botId: bot.id })).json(),
      ).conversations,
  };
}

const field = (page: Page) => page.getByLabel("Message Iris");
const line = (page: Page) => page.locator('[data-slot="bot-message-line"]');
const mine = (page: Page) => page.locator('[data-slot="bot-user-message"]');
const said = (page: Page) => page.locator('[data-slot="bot-assistant-message"]');
const openId = (page: Page) => new URL(page.url()).searchParams.get("conversation");

async function write(page: Page, text: string) {
  await field(page).fill(text);
  // Words are held while the computer is not reached yet, as right after a reload.
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled({
    timeout: 20_000,
  });
  await field(page).press("Enter");
}

test.describe("A Bot conversation that waits for its turn", () => {
  test.setTimeout(120_000);
  // The size and the density of the board, for the shot that `design:conformance` compares with it.
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

  test.beforeAll(async ({ browser }) => {
    root = mkdtempSync("/tmp/sigo-bot-waits-");
    core = await startCore(join(root, "core"), "bot-waits");
    model = await startFakeModelProvider({
      validApiKeys: [API_KEY],
      onAnthropicReply(reply, body) {
        calls.push({ reply, body: JSON.stringify(body), taken: false });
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

  test("a message that finds no free slot says what it waits for, and the line goes when its turn starts", async ({
    page,
  }) => {
    await env.signIn(page);
    const bot = await newBot();
    // Three Side conversations hold the three shared slots: the model answers none of them yet.
    const busy = ["Alpha topic", "Bravo topic", "Charlie topic"];
    for (const topic of busy) {
      await bot.open(topic);
      await expect.poll(() => started([topic])).toEqual([topic]);
    }

    await page.goto(bot.href, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("main", { name: "Iris session" })).toBeVisible({ timeout: 20_000 });
    await openBotHome(page, "conversations");
    await page.locator('[data-slot="bot-new-conversation-button"]').click();
    await write(page, "Write that down as a rule for refunds.");
    await expect.poll(() => openId(page)).toMatch(/^side_/);
    const sideId = openId(page)!;

    // One line under the message, which is not with the Bot yet, and the field stays usable.
    await expect(line(page)).toContainText(WAITS);
    await expect(line(page)).toHaveRole("status");
    await expect(line(page).getByRole("button")).toHaveText(["Edit", "Cancel"]);
    await expect(mine(page)).toHaveAttribute("data-with-bot", "false");
    await expect(field(page)).toBeEditable();
    await expect(field(page)).toHaveValue("");
    // The computer says so, and counts what holds the slots. The turn was neither refused nor started.
    const waitOf = async (conversationId: string) =>
      (await bot.list()).find(({ id }) => id === conversationId)?.waitingTurn;
    const waits = () => waitOf(sideId);
    expect(await waits()).toMatchObject({ busyOwnerConversations: 3, busyOutsideConversations: 0 });
    expect(started(["rule for refunds"])).toEqual([]);
    await recordDesignShot(page, {
      board: "DeskBotChat",
      state: {
        platform: "web",
        state: "sideWaits",
        panel: "conversations",
        width: "wide",
        fresh: "none",
      },
      theme: "light",
    });
    await recordDesignShot(line(page).locator(".."), {
      board: "BotMessage",
      state: { platform: "desk", state: "turns", width: "wide" },
      theme: "light",
    });

    // More can be written while it waits. It joins the same turn, and the line stands under the newest message.
    await write(page, "And one for partial refunds.");
    await expect(mine(page)).toHaveText([
      "Write that down as a rule for refunds.",
      "And one for partial refunds.",
    ]);
    await expect(line(page)).toHaveCount(1);
    // The message shows before the computer has it, and the line follows once it has.
    await expect
      .poll(() => line(page).evaluate((node) => node.parentElement?.textContent))
      .toContain("And one for partial refunds.");

    // The line is still there after a reload.
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(line(page)).toContainText(WAITS, { timeout: 20_000 });

    // Its words can still change, and it can be taken back.
    await line(page).getByRole("button", { name: "Edit" }).click();
    await expect(field(page)).toHaveValue("And one for partial refunds.");
    await write(page, "And one for refunds in parts.");
    await expect(mine(page).last()).toHaveText("And one for refunds in parts.");
    await expect(line(page)).toContainText(WAITS);
    await line(page).getByRole("button", { name: "Cancel" }).click();
    await expect(mine(page)).toHaveText(["Write that down as a rule for refunds."]);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(mine(page)).toHaveCount(2);
    await expect(line(page)).toContainText(WAITS);

    // The Main conversation has a slot of its own and is answered at once.
    await bot.send(bot.main, "Main question");
    await answer("Main question", "Main answer.");
    await expect.poll(() => bot.transcript(bot.main)).toContain("Main answer.");
    // A conversation that came later waits behind this one.
    const { conversationId: deltaId } = await bot.open("Delta topic");
    // The computer said that it waits, so its turn did not start and will not before a slot is free.
    await expect.poll(() => waitOf(deltaId)).toMatchObject({ busyOwnerConversations: 3 });
    expect(started(["rule for refunds", "Delta topic"])).toEqual([]);

    // A slot is free: the turn that waited longest starts, and its line is gone without a reload.
    await answer("Alpha topic", "Alpha answer.");
    await expect.poll(() => started(["rule for refunds"])).toEqual(["rule for refunds"]);
    await expect(line(page)).toHaveCount(0);
    expect(await waits()).toBeUndefined();
    expect(await waitOf(deltaId)).toBeDefined();
    expect(started(["Delta topic"])).toEqual([]);
    await answer("rule for refunds", "The rule is written down.");
    await expect(said(page)).toHaveText("The rule is written down.");
    await expect(line(page)).toHaveCount(0);
    await expect.poll(() => started(["Delta topic"])).toEqual(["Delta topic"]);

    for (const topic of ["Bravo topic", "Charlie topic", "Delta topic"]) {
      await answer(topic, `${topic} answered.`);
    }
  });
});
