import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import {
  botConversationTranscriptSchema,
  listBotConversationsResponseSchema,
  sendBotMessageResponseSchema,
} from "../../contexts/bots/src/contract.ts";
import { botHomeToggle, openBotHome } from "./bot-home.ts";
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

// The conversations of a Bot with its owner on the Web (ADR-0116, decision 0238): the list in Bot home, New
// conversation, and a Side conversation in the place of the Main conversation. The browser talks to the Rust Host
// daemon over the Relay; a scripted model provider answers the turns, so each conversation gets the reply meant for it.

const API_KEY = "sk-ant-e2e-conversations";
const MODEL = { provider: "anthropic", modelId: "claude-haiku-4-5" } as const;

let root: string;
let core: Awaited<ReturnType<typeof startCore>>;
let model: FakeModelProvider;
let env: BrowserBotEnvironment;
let owner: LocalOwnerFetch;
let credentialId: string | undefined;
/** Every call of the model, in the order it arrived. `taken` once a test answered it. */
const calls: { readonly reply: AnthropicReply; readonly body: string; taken: boolean }[] = [];

/** Answers the turn whose request holds `words`, which no other turn of this run does. */
async function answer(words: string, text: string) {
  const waiting = () => calls.find((call) => !call.taken && call.body.includes(words));
  await expect.poll(() => waiting() !== undefined, { timeout: 20_000 }).toBe(true);
  const call = waiting()!;
  call.taken = true;
  call.reply.send(text);
  call.reply.finish();
}

async function newBot(name = "Iris") {
  const created = await owner(BOT_API_PATHS.create, {
    name,
    preset: "blank",
    avatar: { seed: 1, tone: 1 },
  });
  expect(created.status).toBe(200);
  const { bot } = z
    .object({ bot: z.object({ id: z.string(), ownerConversationId: z.string() }) })
    .parse(await created.json());
  const botId = bot.id;
  // A computer holds one credential for a provider: the first Bot connects it, and the others use it.
  if (credentialId === undefined) {
    const connected = await owner("/api/models/credentials/connect", {
      botId,
      provider: MODEL.provider,
      modelId: MODEL.modelId,
      apiKey: API_KEY,
    });
    expect(connected.ok).toBe(true);
    credentialId = z
      .object({ credentials: z.array(z.object({ id: z.string(), provider: z.string() })) })
      .parse(await (await owner("/api/models/overview", {})).json())
      .credentials.find(({ provider }) => provider === MODEL.provider)?.id;
    expect(credentialId).toBeDefined();
  } else {
    const assigned = await owner("/api/models/slots/update", {
      botId,
      brain: { mode: "byok_api", ...MODEL, credentialId },
    });
    expect(assigned.status).toBe(200);
  }
  const send = async (conversationId: string, text: string, more: object = {}) =>
    sendBotMessageResponseSchema.parse(
      await (
        await owner(BOT_API_PATHS.message, {
          botId,
          conversationId,
          text,
          operationId: crypto.randomUUID(),
          ...more,
        })
      ).json(),
    );
  const transcript = async (conversationId: string) =>
    JSON.stringify(
      botConversationTranscriptSchema.parse(
        await (await owner(BOT_API_PATHS.conversation, { botId, conversationId })).json(),
      ).items,
    );
  return {
    id: botId,
    main: bot.ownerConversationId,
    href: env.botHref(botId),
    /** The address of one of its conversations. */
    at(conversationId: string) {
      const url = new URL(env.botHref(botId));
      url.searchParams.set("conversation", conversationId);
      return url.href;
    },
    send,
    transcript,
    list: async () =>
      listBotConversationsResponseSchema.parse(
        await (await owner(BOT_API_PATHS.conversations, { botId })).json(),
      ).conversations,
    /** A Side conversation that the Bot answered, as another device would have left it. */
    async side(first: string, reply: string) {
      const id = `side_${crypto.randomUUID()}`;
      await send(id, first, { opensConversation: true });
      await answer(first, reply);
      await expect.poll(() => transcript(id)).toContain(reply);
      return id;
    },
  };
}

const field = (page: Page) => page.getByLabel("Message Iris");
const heading = (page: Page) => page.locator('[data-slot="bot-page-title"] h1');
const rows = (page: Page) => page.locator('[data-slot="bot-conversation-row"]');
const row = (page: Page, name: string) =>
  page.locator(`[data-slot="bot-conversation-row"][aria-label^="${name}"]`);
/** The rows as they stand: the name of each and its one mark. */
const listed = (page: Page) =>
  rows(page).evaluateAll((list) =>
    list.map((item) => [
      item.querySelector("bdi")?.textContent,
      item.getAttribute("data-mark") ?? "none",
    ]),
  );
/** What the conversation itself says, without the list beside it. */
const spoken = (page: Page) => page.locator('[data-slot="bot-page-body"]');
const said = (page: Page) => page.locator('[data-slot="bot-assistant-message"]');
const back = (page: Page) =>
  page.getByRole("button", { name: "Back to the conversation with Iris" });
const openId = (page: Page) => new URL(page.url()).searchParams.get("conversation");

/** Records the page as a state of the DeskBotChat board for `pnpm design:conformance` (no-op without SIGO_DESIGN_SHOTS). */
const shot = (page: Page, state: string, panel: string, width: "wide" | "narrow" = "wide") =>
  recordDesignShot(page, {
    board: "DeskBotChat",
    state: { platform: "web", state, panel, width, fresh: "none" },
    theme: "light",
  });

async function open(page: Page, href: string) {
  await page.goto(href, { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("main", { name: "Iris session" })).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveTitle("Iris - Sigo");
}

async function write(page: Page, text: string) {
  await field(page).fill(text);
  // Words are held while the computer is not reached yet, as right after a reload.
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled({
    timeout: 20_000,
  });
  await field(page).press("Enter");
}

test.describe("Bot conversations", () => {
  test.describe.configure({ mode: "serial" });
  test.setTimeout(90_000);
  // The size and the density of the board, for the shots that `design:conformance` compares with it.
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

  test.beforeAll(async ({ browser }) => {
    root = mkdtempSync("/tmp/sigo-bot-conversations-");
    core = await startCore(join(root, "core"), "bot-conversations");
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

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await env.signIn(page);
  });

  test("New conversation stores nothing until its first message, which names it and is answered there", async ({
    page,
  }) => {
    const bot = await newBot();
    await open(page, bot.href);
    const list = await openBotHome(page, "conversations");
    await expect(rows(page)).toHaveCount(1);
    await expect(list).toContainText("A new conversation keeps a subject apart.");
    await shot(page, "guardrail", "conversationsOne");

    const add = page.locator('[data-slot="bot-new-conversation-button"]');
    await expect(add).toHaveText("New conversation");
    await add.click();
    await expect(add).toHaveAttribute("aria-pressed", "true");
    await expect(heading(page)).toHaveText("New conversation");
    await expect(page.locator('[data-slot="bot-new-conversation"]')).toContainText(
      "What is this one about?",
    );
    expect(openId(page)).toBe("new");
    await shot(page, "new", "conversations");

    // Left without a message: the list and the computer have what they had.
    await back(page).click();
    await expect(heading(page)).toHaveText("Iris");
    expect(openId(page)).toBeNull();
    await expect(rows(page)).toHaveCount(1);
    expect(await bot.list()).toHaveLength(1);

    // The empty page survives a reload, and still stores nothing.
    await add.click();
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(heading(page)).toHaveText("New conversation", { timeout: 20_000 });
    // What stands beside a conversation other than Main is the list of them.
    await expect(botHomeToggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(add).toHaveAttribute("aria-pressed", "true");
    expect(await bot.list()).toHaveLength(1);

    await write(page, "Plan the amber launch");
    await expect(page.locator('[data-slot="bot-user-message"]')).toHaveText(
      "Plan the amber launch",
    );
    await expect.poll(() => openId(page)).toMatch(/^side_/);
    const sideId = openId(page)!;
    await expect(heading(page)).toHaveText("Plan the amber launch");
    await expect(row(page, "Plan the amber launch")).toHaveAttribute("aria-current", "page");
    await expect(row(page, "Main conversation")).not.toHaveAttribute("aria-current");
    await expect(add).toHaveAttribute("aria-pressed", "false");
    await expect(field(page)).toHaveValue("");

    await answer("Plan the amber launch", "The amber plan is ready.");
    await expect(said(page)).toHaveText("The amber plan is ready.");
    expect((await bot.list()).map(({ id, title }) => ({ id, title }))).toEqual([
      { id: bot.main, title: "" },
      { id: sideId, title: "Plan the amber launch" },
    ]);

    // The Main conversation heard none of it.
    await back(page).click();
    await expect(heading(page)).toHaveText("Iris");
    await expect(spoken(page).getByText("The amber plan is ready.")).toHaveCount(0);
    expect(await bot.transcript(bot.main)).not.toContain("amber");
  });

  test("the list has Main on top and the others by their last message, with a dot on what was not read", async ({
    page,
  }) => {
    const bot = await newBot();
    const older = await bot.side("Older topic", "Older answer.");
    const newer = await bot.side("Newer topic", "Newer answer.");
    await open(page, bot.href);
    await expect(botHomeToggle(page)).toHaveAccessibleName(/^Iris, 2 not read, /);
    await expect(botHomeToggle(page).locator('[data-slot="status-dot"]')).toHaveAttribute(
      "data-tone",
      "done",
    );

    await shot(page, "unread", "closed");
    await openBotHome(page, "conversations");
    await expect
      .poll(() => listed(page))
      .toEqual([
        ["Main conversation", "none"],
        ["Newer topic", "unread"],
        ["Older topic", "unread"],
      ]);
    await expect(row(page, "Newer topic")).toHaveAccessibleName(/^Newer topic\. .*\. Not read$/);
    await shot(page, "unread", "conversationsUnread");
    await expect(row(page, "Main conversation")).toHaveAttribute("aria-current", "page");
    await expect(row(page, "Older topic").locator('[data-slot="status-dot"]')).toHaveAttribute(
      "data-tone",
      "done",
    );

    // Opening one takes its dot away, here and on the computer. The other keeps its own.
    await row(page, "Older topic").click();
    await expect(heading(page)).toHaveText("Older topic");
    expect(openId(page)).toBe(older);
    await expect(said(page)).toHaveText("Older answer.");
    await expect(row(page, "Older topic")).toHaveAttribute("aria-current", "page");
    await expect(row(page, "Older topic")).not.toHaveAttribute("data-mark");
    await expect(row(page, "Older topic").locator('[data-slot="status-dot"]')).toHaveCount(0);
    await expect(botHomeToggle(page)).toHaveAccessibleName(/^Iris, 1 not read, /);
    await expect
      .poll(async () => (await bot.list()).map(({ id, unread }) => ({ id, unread })))
      .toEqual([
        { id: bot.main, unread: false },
        { id: newer, unread: true },
        { id: older, unread: false },
      ]);

    // In a wide window the list stands beside the conversation.
    await expect(page.locator('[data-slot="bot-page"]')).toHaveAttribute(
      "data-placement",
      "beside",
    );
    await expect(field(page)).toBeEditable();
    await shot(page, "side", "conversations");
    // Without the list the conversation has the page, and the name of the Bot keeps the dot of the one not read.
    await botHomeToggle(page).click();
    await expect(page.locator('[data-slot="bot-page"]')).toHaveAttribute("data-panel", "closed");
    await expect(botHomeToggle(page).locator('[data-slot="status-dot"]')).toBeVisible();
    await shot(page, "side", "closed");
    await botHomeToggle(page).click();
    await expect(row(page, "Older topic")).toBeVisible();

    // A new message moves its conversation up, under Main.
    await write(page, "One more thing");
    await answer("One more thing", "Of course.");
    await expect(said(page).last()).toHaveText("Of course.");
    await expect
      .poll(() => listed(page))
      .toEqual([
        ["Main conversation", "none"],
        ["Older topic", "none"],
        ["Newer topic", "unread"],
      ]);

    // The arrow leads back to the Main conversation.
    await back(page).click();
    await expect(heading(page)).toHaveText("Iris");
    expect(openId(page)).toBeNull();
    await expect(row(page, "Main conversation")).toHaveAttribute("aria-current", "page");
    await expect(spoken(page).getByText("Of course.", { exact: true })).toHaveCount(0);
  });

  test("a conversation has an address: reload, Back and a pasted link lead to it, and a missing one to Main", async ({
    page,
  }) => {
    const bot = await newBot();
    const refunds = await bot.side("Refunds after a partial capture", "The second capture fails.");
    await open(page, bot.href);
    await openBotHome(page, "conversations");
    await row(page, "Refunds after a partial capture").click();
    await expect(heading(page)).toHaveText("Refunds after a partial capture");
    const address = page.url();
    expect(openId(page)).toBe(refunds);

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(heading(page)).toHaveText("Refunds after a partial capture", { timeout: 20_000 });
    await expect(said(page)).toHaveText("The second capture fails.");

    // Back and forward walk the conversations as they were opened.
    await back(page).click();
    await expect(heading(page)).toHaveText("Iris");
    await page.goBack();
    await expect(heading(page)).toHaveText("Refunds after a partial capture");
    await page.goBack();
    await expect(heading(page)).toHaveText("Iris");

    // A pasted link, in a page that never saw the list.
    const pasted = await page.context().newPage();
    await pasted.setViewportSize({ width: 1440, height: 900 });
    await open(pasted, address);
    await expect(heading(pasted)).toHaveText("Refunds after a partial capture");
    await expect(said(pasted)).toHaveText("The second capture fails.");

    // The Bot has no such conversation: the page says so, and its address names the Main conversation.
    const missing = new URL(address);
    missing.searchParams.set("conversation", "side_that_never_was");
    await open(pasted, missing.href);
    await expect(heading(pasted)).toHaveText("Iris");
    await expect(pasted.getByRole("status").filter({ hasText: "no longer exists" })).toHaveText(
      "The conversation in this link no longer exists. This is the Main conversation.",
    );
    await expect.poll(() => openId(pasted)).toBeNull();
    await expect(field(pasted)).toBeEditable();
    await pasted.close();
  });

  test("each conversation keeps the words that were not sent in it", async ({ page }) => {
    const bot = await newBot();
    await bot.side("Coupon rounding", "Rounded down in both places.");
    await open(page, bot.href);
    await openBotHome(page, "conversations");

    await field(page).fill("for the Main conversation");
    await row(page, "Coupon rounding").click();
    await expect(heading(page)).toHaveText("Coupon rounding");
    await expect(field(page)).toHaveValue("");
    await field(page).fill("half a thought about coupons");

    await row(page, "Main conversation").click();
    await expect(heading(page)).toHaveText("Iris");
    await expect(field(page)).toHaveValue("for the Main conversation");

    await row(page, "Coupon rounding").click();
    await expect(field(page)).toHaveValue("half a thought about coupons");

    // The drafts are kept on this device, so they are there after a reload too.
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(heading(page)).toHaveText("Coupon rounding", { timeout: 20_000 });
    await expect(field(page)).toHaveValue("half a thought about coupons");
    await back(page).click();
    await expect(field(page)).toHaveValue("for the Main conversation");
  });

  test("while the Bot answers in one conversation, a message in another gets its own answer", async ({
    page,
  }) => {
    const bot = await newBot();
    await bot.side("Count the copper coins", "Seven copper coins.");
    await open(page, bot.href);
    await openBotHome(page, "conversations");

    await write(page, "What is violet?");
    await expect(page.getByRole("button", { name: "Stop Iris" })).toBeVisible();
    await expect(row(page, "Main conversation")).toHaveAttribute("data-mark", "working");

    // The turn of the Main conversation still runs when the other conversation is asked.
    await row(page, "Count the copper coins").click();
    await expect(heading(page)).toHaveText("Count the copper coins");
    await expect(page.getByRole("button", { name: "Stop Iris" })).toHaveCount(0);
    await write(page, "And the silver ones?");
    await answer("And the silver ones?", "Four silver coins.");
    await expect(said(page).last()).toHaveText("Four silver coins.");
    await expect(spoken(page).getByText("violet")).toHaveCount(0);

    await answer("What is violet?", "Violet is a color.");
    await row(page, "Main conversation").click();
    await expect(heading(page)).toHaveText("Iris");
    // The Main conversation begins with the greeting of the Bot.
    await expect(said(page).last()).toHaveText("Violet is a color.");
    await expect(spoken(page).getByText("silver")).toHaveCount(0);

    const copper = calls.find((call) => call.body.includes("And the silver ones?"))!;
    expect(copper.body).toContain("Seven copper coins.");
    expect(copper.body).not.toContain("violet");
    expect(calls.find((call) => call.body.includes("What is violet?"))!.body).not.toContain(
      "copper",
    );
  });

  test("the sidebar keeps one row for the Bot, and it says when any conversation was not read", async ({
    page,
  }) => {
    const iris = await newBot();
    const nova = await newBot("Nova");
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    const irisRow = sidebar.locator(`[data-slot="bot-row"][data-bot-id="${iris.id}"]`);
    await page.goto(nova.href, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("main", { name: "Nova session" })).toBeVisible({ timeout: 20_000 });
    await expect(irisRow).toHaveAttribute("data-unread", "false");

    // Iris answers in a Side conversation while another Bot is on the page.
    const side = await iris.side("Names for the Pro plan", "Then it stays Pro.");
    await expect(irisRow).toHaveAttribute("data-unread", "true", { timeout: 20_000 });
    await expect(irisRow).toHaveCount(1);
    await expect(sidebar.getByText("Names for the Pro plan")).toHaveCount(0);

    // Its Main conversation was read all along, so the Bot stays not read until the Side conversation is opened.
    await irisRow.click();
    await expect(heading(page)).toHaveText("Iris");
    await expect(botHomeToggle(page)).toHaveAccessibleName(/^Iris, 1 not read, /);
    await openBotHome(page, "conversations");
    await row(page, "Names for the Pro plan").click();
    await expect(said(page)).toHaveText("Then it stays Pro.");
    await expect
      .poll(async () => (await iris.list()).find(({ id }) => id === side)?.unread)
      .toBe(false);

    await sidebar.locator(`[data-slot="bot-row"][data-bot-id="${nova.id}"]`).click();
    await expect(page.getByRole("main", { name: "Nova session" })).toBeVisible();
    await expect(irisRow).toHaveAttribute("data-unread", "false", { timeout: 20_000 });
  });

  test("a card that waits marks its conversation, and its link opens the conversation it is in", async ({
    page,
  }) => {
    const bot = await newBot();
    const sideId = `side_${crypto.randomUUID()}`;
    const pending = async () =>
      z
        .object({
          decisionCards: z.array(
            z.object({ id: z.string(), status: z.string(), conversationId: z.string() }),
          ),
        })
        .parse(await (await owner(BOT_API_PATHS.get, { botId: bot.id })).json())
        .decisionCards.filter(({ status }) => status === "pending");
    // The model refuses the turn of a Side conversation, so a card waits for the owner there.
    model.setFailureMode("model_unavailable");
    try {
      await bot.send(sideId, "Weigh the brass scale", { opensConversation: true });
      await expect.poll(pending, { timeout: 15_000 }).toMatchObject([{ conversationId: sideId }]);
    } finally {
      model.setFailureMode("none");
    }
    const [card] = await pending();

    await open(page, bot.href);
    await openBotHome(page, "conversations");
    const waiting = row(page, "Weigh the brass scale");
    await expect(waiting).toHaveAttribute("data-mark", "needs");
    await expect(waiting).toHaveAccessibleName(/\. Needs you$/);
    await expect(waiting.locator('[data-slot="status-dot"]')).toHaveAttribute(
      "data-tone",
      "attention",
    );
    await expect(spoken(page).locator('[data-slot="bot-decision-card"]')).toHaveCount(0);

    // The row of the Bot counts what waits, and it leads to the conversation in which it does.
    await page.locator(`[data-slot="bot-row"][data-bot-id="${bot.id}"]`).click();
    await expect(heading(page)).toHaveText("Weigh the brass scale");
    await expect.poll(() => openId(page)).toBe(sideId);
    // The way back leads to the Main conversation, although something still waits.
    await back(page).click();
    await expect(heading(page)).toHaveText("Iris");
    expect(openId(page)).toBeNull();

    // The link of the card, as a notice carries it, names the Bot and the card only.
    const link = new URL(bot.href);
    link.searchParams.set("decision", card!.id);
    await open(page, link.href);
    await expect(heading(page)).toHaveText("Weigh the brass scale");
    await expect.poll(() => openId(page)).toBe(sideId);
    // The list stands beside a conversation that a link opened, with that one marked.
    await expect(botHomeToggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(waiting).toHaveAttribute("aria-current", "page");
    // A message without an answer says so itself, and no card does (decision 0277).
    const shown = spoken(page).locator('[data-slot="bot-message-line"]');
    await expect(shown).toContainText("No answer.");
    await expect(page.locator('[data-slot="bot-decision-card"]')).toHaveCount(0);
    // The decision of the link does not lead back to it.
    await back(page).click();
    await expect(heading(page)).toHaveText("Iris");
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(heading(page)).toHaveText("Iris", { timeout: 20_000 });
    await openBotHome(page, "conversations");
    await waiting.click();
    await expect(shown).toBeVisible();

    // It is answered where it stands, and the Bot answers in that conversation.
    await shown.getByRole("button", { name: "Try again" }).click();
    await answer("Weigh the brass scale", "It weighs two pounds.");
    await expect(said(page).last()).toHaveText("It weighs two pounds.");
    await expect(waiting).not.toHaveAttribute("data-mark");
    expect(await bot.transcript(bot.main)).not.toContain("brass");
  });

  test("in a narrow window the list lies over the conversation, and choosing a row gives the page back", async ({
    page,
  }) => {
    const bot = await newBot();
    await bot.side("Pricing page copy", "Shorter is better.");
    await page.setViewportSize({ width: 1000, height: 900 });
    await open(page, bot.href);
    await openBotHome(page, "conversations");
    const botPage = page.locator('[data-slot="bot-page"]');
    await expect(botPage).toHaveAttribute("data-placement", "over");
    await expect(page.locator('[data-slot="bot-page-body"]')).toHaveAttribute("inert");

    await row(page, "Pricing page copy").click();
    await expect(botPage).toHaveAttribute("data-panel", "closed");
    await expect(heading(page)).toHaveText("Pricing page copy");
    await expect(said(page)).toHaveText("Shorter is better.");
    await expect(field(page)).toBeEditable();
    await shot(page, "side", "closed", "narrow");
    await botHomeToggle(page).click();
    await expect(row(page, "Pricing page copy")).toHaveAttribute("aria-current", "page");
    await shot(page, "side", "conversations", "narrow");
  });

  test("the owner renames a conversation in its row and in its title, and Main has no menu", async ({
    page,
  }) => {
    const bot = await newBot();
    const side = await bot.side("Refund the rest", "Refund it from the capture.");
    const title = async () => (await bot.list()).find(({ id }) => id === side);
    await open(page, bot.at(side));
    await openBotHome(page, "conversations");
    const items = page.getByRole("menuitem");
    const name = page.getByLabel("Name of this conversation");
    const selected = () =>
      name.evaluate((input: HTMLInputElement) =>
        input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0),
      );

    // The Main conversation can be neither renamed, archived nor deleted, so it has no menu.
    // Its row leaves the right click to the browser, so no menu can still be on its way.
    expect(
      await row(page, "Main conversation").evaluate((node) =>
        node.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
      ),
    ).toBe(true);
    await expect(page.getByRole("menu")).toHaveCount(0);

    // In the list the menu opens with a right click, and the row is the field.
    await row(page, "Refund the rest").click({ button: "right" });
    await expect(items).toHaveText(["Rename…", "Archive", "Delete…"]);
    await shot(page, "side", "conversationsMenu");
    await items.first().click();
    await expect(name).toBeFocused();
    expect(await selected()).toBe("Refund the rest");
    await shot(page, "side", "conversationsRename");
    await name.fill("Refunds");
    await name.press("Enter");
    await expect(row(page, "Refunds")).toBeFocused();
    await expect(heading(page)).toHaveText("Refunds");
    await expect.poll(title).toMatchObject({ title: "Refunds", titleSource: "owner" });

    // Esc keeps the old name, and so does a blank field.
    await row(page, "Refunds").click({ button: "right" });
    await items.first().click();
    await name.fill("Something else");
    await name.press("Escape");
    await expect(row(page, "Refunds")).toBeVisible();
    await row(page, "Refunds").click({ button: "right" });
    await items.first().click();
    await name.fill("  ");
    await name.press("Enter");
    await expect(row(page, "Refunds")).toBeVisible();
    expect(await title()).toMatchObject({ title: "Refunds" });

    // In the title row the name is a button with the same menu, and the field stands in its place.
    await botHomeToggle(page).click();
    const named = page.locator('[data-slot="bot-conversation-name"]');
    await named.click();
    await expect(items).toHaveText(["Rename…", "Archive", "Delete…"]);
    await shot(page, "sideMenu", "closed");
    await items.first().click();
    await expect(name).toBeFocused();
    expect(await selected()).toBe("Refunds");
    await shot(page, "sideRename", "closed");
    await name.fill("Refunds after a partial capture");
    await name.press("Enter");
    await expect(heading(page)).toHaveText("Refunds after a partial capture");
    await expect(named).toBeFocused();
    await expect.poll(title).toMatchObject({ title: "Refunds after a partial capture" });
    // The name stays after a reload: the computer has it.
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(heading(page)).toHaveText("Refunds after a partial capture", { timeout: 20_000 });

    // The Return that keeps a name does not open the conversation whose row it goes back to.
    await back(page).click();
    await expect(heading(page)).toHaveText("Iris");
    await openBotHome(page, "conversations");
    await row(page, "Refunds after a partial capture").click({ button: "right" });
    await items.first().click();
    await name.fill("Partial refunds");
    await name.press("Enter");
    await expect(row(page, "Partial refunds")).toBeFocused();
    await expect.poll(title).toMatchObject({ title: "Partial refunds" });
    await expect(heading(page)).toHaveText("Iris");
    expect(openId(page)).toBeNull();
  });

  test("an archived conversation is under Archived and read there, counts for no dot, and a message brings it back", async ({
    page,
  }) => {
    const bot = await newBot();
    const side = await bot.side("Safari 15 support", "Keep the pay button working there.");
    const stored = async () => (await bot.list()).find(({ id }) => id === side);
    // What the row of the Bot in the sidebar shows as not read.
    const botUnread = async () =>
      z
        .object({ bot: z.object({ unread: z.boolean() }) })
        .parse(await (await owner(BOT_API_PATHS.get, { botId: bot.id })).json()).bot.unread;
    expect(await botUnread()).toBe(true);
    await open(page, bot.href);
    await openBotHome(page, "conversations");
    await expect(botHomeToggle(page)).toHaveAccessibleName(/^Iris, 1 not read, /);

    // Archive asks nothing. The conversation is under Archived, and it no longer says that something was not read.
    await row(page, "Safari 15 support").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Archive" }).click();
    const fold = page.locator('[data-slot="bot-archived-conversations"]');
    await expect(fold).toHaveText("Archived1");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(rows(page)).toHaveCount(1);
    await expect(botHomeToggle(page)).not.toHaveAccessibleName(/not read/);
    expect(await botUnread()).toBe(false);
    expect((await stored())?.archivedAt).toEqual(expect.any(Number));

    // It is opened and read like any other, and plain words say what the next message does.
    await fold.click();
    await shot(page, "guardrail", "conversationsArchived");
    await row(page, "Safari 15 support").click();
    await expect(heading(page)).toHaveText("Safari 15 support");
    await expect(said(page)).toHaveText("Keep the pay button working there.");
    await expect(page.locator('[data-slot="message-composer-note"]')).toHaveText(
      "Archived. Your next message brings it back.",
    );
    await shot(page, "sideArchived", "conversations");
    // An archived conversation is not archived again.
    await row(page, "Safari 15 support").click({ button: "right" });
    await expect(page.getByRole("menuitem")).toHaveText(["Rename…", "Delete…"]);
    await page.keyboard.press("Escape");
    await page.locator('[data-slot="bot-conversation-name"]').click();
    await expect(page.getByRole("menuitem")).toHaveText(["Rename…", "Delete…"]);
    await page.keyboard.press("Escape");

    // A message in it brings it back to the list, and it is answered there.
    await write(page, "And Safari 16?");
    await answer("And Safari 16?", "Safari 16 stays.");
    await expect(said(page).last()).toHaveText("Safari 16 stays.");
    await expect(fold).toHaveCount(0);
    await expect
      .poll(() => listed(page))
      .toEqual([
        ["Main conversation", "none"],
        ["Safari 15 support", "none"],
      ]);
    await expect(page.locator('[data-slot="message-composer-note"]')).toHaveCount(0);
    expect((await stored())?.archivedAt).toBeNull();
  });

  test("a delete asks first and says what is lost and what stays, then the conversation is gone with its card and its draft", async ({
    page,
  }) => {
    const bot = await newBot();
    const kept = await bot.side("Names for the Pro plan", "Then it stays Pro.");
    const sideId = `side_${crypto.randomUUID()}`;
    const needsYou = async () =>
      z
        .object({ bot: z.object({ needsYouCount: z.number() }) })
        .parse(await (await owner(BOT_API_PATHS.get, { botId: bot.id })).json()).bot.needsYouCount;
    // The model refuses the turn of a Side conversation, so a card waits for the owner there.
    model.setFailureMode("model_unavailable");
    try {
      await bot.send(sideId, "Refunds after a partial capture", { opensConversation: true });
      await expect.poll(needsYou, { timeout: 15_000 }).toBe(1);
    } finally {
      model.setFailureMode("none");
    }
    await open(page, bot.at(sideId));
    await openBotHome(page, "conversations");
    await expect(row(page, "Refunds after a partial capture")).toHaveAttribute(
      "data-mark",
      "needs",
    );
    await field(page).fill("Not sent yet");
    const drafts = () =>
      page.evaluate(() =>
        Object.keys(localStorage).filter((key) => key.startsWith("sigo:bot-draft:v2:")),
      );
    await expect.poll(drafts).toEqual([expect.stringContaining(sideId)]);

    await page.locator('[data-slot="bot-conversation-name"]').click();
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByRole("heading")).toHaveText(
      "Delete “Refunds after a partial capture”?",
    );
    await expect(dialog).toContainText(
      "Its messages and the cards in it that you have not answered are deleted for good, but its Tasks stay.",
    );
    await expect(dialog).not.toContainText("is answering");
    await shot(page, "sideDelete", "conversations");
    // Cancel leaves everything as it was.
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect(await bot.list()).toHaveLength(3);

    await row(page, "Refunds after a partial capture").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    // The Main conversation stands there, with no word that something is missing: the owner knows.
    await expect(heading(page)).toHaveText("Iris");
    expect(openId(page)).toBeNull();
    await expect(spoken(page)).not.toContainText("no longer exists");
    await expect
      .poll(() => listed(page))
      .toEqual([
        ["Main conversation", "none"],
        ["Names for the Pro plan", "unread"],
      ]);
    expect((await bot.list()).map(({ id }) => id)).toEqual([bot.main, kept]);
    expect(await needsYou()).toBe(0);
    await expect.poll(drafts).toEqual([]);
    // It is gone on the computer: a reload shows the same.
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(heading(page)).toHaveText("Iris", { timeout: 20_000 });
    await openBotHome(page, "conversations");
    await expect(rows(page)).toHaveCount(2);
  });

  test("Start fresh beside a Side conversation empties that conversation and leaves Main as it was", async ({
    page,
  }) => {
    const bot = await newBot();
    await bot.send(bot.main, "Remember the teal kettle");
    await answer("teal kettle", "Noted, the kettle is teal.");
    const side = await bot.side("Count the olive jars", "Nine olive jars.");
    await open(page, bot.at(side));
    await expect(said(page)).toHaveText("Nine olive jars.");

    const home = await openBotHome(page, "settings");
    await home.getByRole("button", { name: "Start fresh\u2026" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByRole("heading")).toHaveText("Start fresh in this conversation?");
    await expect(dialog).toContainText("its other conversations stay as they are");
    await dialog.getByRole("button", { name: "Start fresh", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    // The messages stay in sight, and the model gets none of them again.
    await expect(said(page)).toHaveText("Nine olive jars.");
    await write(page, "And the pickles?");
    await answer("And the pickles?", "I have not counted them.");
    await expect(said(page).last()).toHaveText("I have not counted them.");
    expect(calls.find(({ body }) => body.includes("And the pickles?"))!.body).not.toContain(
      "olive jars",
    );
    // Main still knows what was said there.
    await bot.send(bot.main, "Which color was it?");
    await answer("Which color was it?", "Teal.");
    expect(calls.find(({ body }) => body.includes("Which color was it?"))!.body).toContain(
      "teal kettle",
    );
  });

  test("deleting the conversation in which the Bot answers says that it stops, and it does", async ({
    page,
  }) => {
    const bot = await newBot();
    const sideId = `side_${crypto.randomUUID()}`;
    await bot.send(sideId, "Count the amber crates", { opensConversation: true });
    await expect
      .poll(() => calls.some(({ taken, body }) => !taken && body.includes("amber crates")))
      .toBe(true);
    const turn = calls.find(({ body }) => body.includes("amber crates"))!;
    turn.taken = true;
    await open(page, bot.at(sideId));
    await expect(page.getByRole("button", { name: "Stop", exact: false })).toBeVisible();

    await page.locator('[data-slot="bot-conversation-name"]').click();
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(
      "but its Tasks stay. Iris is answering in it now, and that stops.",
    );
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(heading(page)).toHaveText("Iris");
    await expect.poll(() => turn.reply.disconnected()).toBe(true);
    expect((await bot.list()).map(({ id }) => id)).toEqual([bot.main]);
    // Nothing of the turn that ended reaches the Main conversation.
    expect(await bot.transcript(bot.main)).not.toContain("amber");
  });
});
