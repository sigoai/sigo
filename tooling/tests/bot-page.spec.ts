import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";
import { z } from "zod";

import { BotsService } from "../../packages/daemon-protocol/src/index.ts";
import { installApiProbe } from "./api-probe.ts";
import { openBotHome, openBotKnowledge, openBotSettings } from "./bot-home.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";

// The Bot page lays out the conversation and Bot home by itself (decision 0203): what is measured here is the space that
// the conversation really gets, the keyboard, and what is kept.

const RIGHT_PANEL_SHORTCUT = process.platform === "darwin" ? "Meta+Alt+b" : "Control+Alt+b";
/** The navigation and the list take 72px and 232px of a wide window. */
const SIDEBAR = 304;

const botPage = (page: Page) => page.locator('[data-slot="bot-page"]');
const conversation = (page: Page) => page.locator('[data-slot="bot-session-card"]');
const home = (page: Page) => page.locator('[data-slot="bot-home"]');
const tasksButton = (page: Page) => page.locator('[data-slot="bot-tasks-button"]');
const settingsButton = (page: Page) => page.locator('[data-slot="bot-settings-button"]');
const edge = (page: Page) => page.getByRole("separator", { name: "Resize Bot home" });
const botRow = (page: Page, botId: string) =>
  page
    .getByRole("complementary", { name: "Sidebar" })
    .locator(`[data-slot="bot-row"][data-bot-id="${botId}"]`);

async function box(locator: Locator) {
  const { left, top, width, height } = await locator.evaluate((element) =>
    element.getBoundingClientRect().toJSON(),
  );
  return { left, top, width, height };
}

async function expectBeside(page: Page, pageWidth: number, homeWidth: number) {
  await expect(botPage(page)).toHaveAttribute("data-placement", "beside");
  await expect
    .poll(async () => (await box(conversation(page))).width)
    .toBeCloseTo(pageWidth - homeWidth - 24, 0);
  const [left, right] = [await box(conversation(page)), await box(home(page))];
  expect(right.width).toBeCloseTo(homeWidth, 0);
  expect(right.left - (left.left + left.width)).toBeCloseTo(8, 0);
  expect([right.top, right.height]).toEqual([left.top, left.height]);
}

let root: string;
let core: Awaited<ReturnType<typeof startCore>>;
let env: BrowserBotEnvironment;
let irisId: string;
let novaId: string;

async function createBot(name: string, seed: number): Promise<string> {
  const owner = await env.owner();
  const res = await owner(BOT_API_PATHS.create, {
    name,
    preset: "blank",
    avatar: { seed, tone: seed },
  });
  expect(res.status).toBe(200);
  return z.object({ bot: z.object({ id: z.string() }) }).parse(await res.json()).bot.id;
}

test.describe("Bot page", () => {
  test.setTimeout(60_000);

  test.beforeAll(async ({ browser }) => {
    root = mkdtempSync("/tmp/sigo-bot-page-");
    core = await startCore(join(root, "core"), "bot-page");
    env = await startBrowserBotEnvironment({ browser, root, coreSocket: core.socketPath });
    irisId = await createBot("Iris", 1);
    novaId = await createBot("Nova", 2);
  });

  test.afterAll(async () => {
    await env?.dispose();
    await core?.stop();
    rmSync(root, { recursive: true, force: true });
  });

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await env.signIn(page);
    await page.goto(env.botHref(irisId), { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("main", { name: "Iris session" })).toBeVisible({ timeout: 20_000 });
  });

  test("the conversation has the page to itself, and makes room for Bot home beside it", async ({
    page,
  }) => {
    const pageWidth = 1440 - SIDEBAR;
    await expect(botPage(page)).toHaveAttribute("data-panel", "closed");
    expect(await box(conversation(page))).toEqual({
      left: SIDEBAR + 8,
      top: 8,
      width: pageWidth - 16,
      height: 884,
    });
    await expect(home(page)).toBeHidden();

    await tasksButton(page).click();
    await expect(tasksButton(page)).toHaveAttribute("aria-pressed", "true");
    await expectBeside(page, pageWidth, 332);
    await expect(page.getByLabel("Message Iris")).toBeEditable();

    // What is said fits the space it has: nothing is cut off at the sides.
    const overflow = await conversation(page).evaluate(
      (element) => element.scrollWidth - element.clientWidth,
    );
    expect(overflow).toBe(0);

    await page.keyboard.press(RIGHT_PANEL_SHORTCUT);
    await expect(home(page)).toBeHidden();
    await expect
      .poll(async () => (await box(conversation(page))).width)
      .toBeCloseTo(pageWidth - 16, 0);
    // The Files command has nothing to show on this page.
    await expect(page.locator("[data-right-rail-toggle]")).toHaveCount(0);
  });

  test("the page, not the window, decides when Bot home lies over the conversation", async ({
    page,
  }) => {
    await tasksButton(page).click();
    // 836 = 8 + 480 + 8 + 332 + 8: the narrowest page with both side by side.
    await page.setViewportSize({ width: 836 + SIDEBAR, height: 900 });
    const pageWidth = (await box(botPage(page))).width;
    expect(pageWidth).toBe(836);
    await expectBeside(page, 836, 332);
    expect((await box(conversation(page))).width).toBe(480);

    await page.setViewportSize({ width: 835 + SIDEBAR, height: 900 });
    await expect(botPage(page)).toHaveAttribute("data-placement", "over");
    await expect.poll(async () => (await box(conversation(page))).width).toBe(835 - 16);
    const [card, over] = [await box(conversation(page)), await box(home(page))];
    expect(over.width).toBe(332);
    expect(over.top - card.top).toBe(44);
    expect(card.left + card.width - (over.left + over.width)).toBe(8);
  });

  test("over the conversation, the veil and Esc close it and give the keyboard to the button", async ({
    page,
  }) => {
    // 390px for the page, beside the navigation.
    await page.setViewportSize({ width: 390 + 72, height: 844 });
    const composer = page.getByLabel("Message Iris");
    await composer.fill("Half a thought");
    await page.getByRole("button", { name: "Choose a model" }).press("Enter");
    await expect(botPage(page)).toHaveAttribute("data-placement", "over");
    expect((await box(home(page))).width).toBe(332);
    expect((await box(conversation(page))).width).toBe(390 - 16);
    // Nothing of the conversation, such as Jump to latest, floats over it.
    await expect(conversation(page)).toHaveCSS("isolation", "isolate");
    // The keyboard is in Bot home, and what lies behind it is out of reach.
    await expect
      .poll(() => home(page).evaluate((element) => element.contains(document.activeElement)))
      .toBe(true);
    for (let press = 0; press < 12; press += 1) {
      await page.keyboard.press("Tab");
      expect(await composer.evaluate((element) => element === document.activeElement)).toBe(false);
    }

    // Esc closes a tooltip first, such as the one of the navigation that the keyboard just left.
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(home(page)).toBeHidden();
    await expect(settingsButton(page)).toBeFocused();

    await tasksButton(page).click();
    await page.locator('[data-slot="bot-home-veil"]').click({ position: { x: 5, y: 400 } });
    await expect(home(page)).toBeHidden();
    await expect(tasksButton(page)).toBeFocused();
    await expect(composer).toHaveValue("Half a thought");
  });

  test("its edge is dragged or moved with the arrow keys, and stays there for every Bot", async ({
    page,
  }) => {
    const pageWidth = 1440 - SIDEBAR;
    await tasksButton(page).click();
    await expectBeside(page, pageWidth, 332);

    const { left, top } = await box(home(page));
    await page.mouse.move(left + 2, top + 300);
    await page.mouse.down();
    await page.mouse.move(left - 38, top + 300, { steps: 4 });
    // The conversation follows while the edge is held.
    await expectBeside(page, pageWidth, 372);
    await page.mouse.move(left - 400, top + 300, { steps: 4 });
    await expectBeside(page, pageWidth, 472);
    await page.mouse.move(left - 58, top + 300, { steps: 4 });
    await page.mouse.up();
    await expectBeside(page, pageWidth, 392);

    await edge(page).focus();
    await page.keyboard.press("ArrowRight");
    await expectBeside(page, pageWidth, 376);

    await botRow(page, novaId).click();
    await expect(page.getByRole("complementary", { name: "Nova: Tasks" })).toBeVisible();
    await expectBeside(page, pageWidth, 376);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("complementary", { name: "Nova: Tasks" })).toBeVisible();
    await expectBeside(page, pageWidth, 376);
  });

  test("it can be turned around while it moves, without a jump", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    // The test moves the time on frame by frame: on a busy machine one real frame can be the whole way.
    await page.clock.install();
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(tasksButton(page)).toBeVisible({ timeout: 20_000 });
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
    // Stand exactly on a frame: between two, a press also catches the card up to the time of the press.
    const frameAt = await page.evaluateHandle(() => {
      const seen = { at: 0 };
      requestAnimationFrame((at) => {
        seen.at = at;
      });
      return seen;
    });
    await page.clock.runFor(16);
    const past = await frameAt.evaluate((seen) => performance.now() - seen.at);
    await page.clock.runFor(16 - Math.round(past));
    const right = () =>
      page
        .locator('[data-slot="bot-session-card"]')
        .evaluate((card) => card.getBoundingClientRect().right);
    // Pressed in the page itself: a pointer would wait for frames that do not come.
    const press = () =>
      tasksButton(page).evaluate((button: HTMLElement) => {
        button.click();
      });
    const nextFrame = async () => {
      await page.clock.runFor(16);
      samples.push(await right());
    };
    const closed = await right();
    const samples = [closed];
    await press();
    // Until it is on its way, and then the other way.
    for (let count = 0; count < 60 && closed - samples.at(-1)! < 80; count += 1) await nextFrame();
    const turned = samples.at(-1)!;
    await press();
    samples.push(await right());
    for (let count = 0; count < 120; count += 1) await nextFrame();
    const hidden = await page
      .locator('[data-slot="bot-home"]')
      .evaluate((panel) => getComputedStyle(panel).visibility);
    const end = { turned, closed, hidden };
    expect(end.closed - end.turned).toBeGreaterThanOrEqual(80);
    // It was turned around on its way, so it never came to where an open Bot home leaves the card.
    expect(Math.min(...samples)).toBeGreaterThan(end.closed - 340);
    // The press itself moves nothing: the card goes on from where it was.
    const pressed = samples.indexOf(end.turned);
    expect(samples[pressed + 1]).toBeCloseTo(end.turned, 0);
    expect(samples.at(-1)).toBeCloseTo(end.closed, 0);
    expect(end.hidden).toBe("hidden");
  });

  test("Tasks and Settings take turns in one card, and what is written in Rules is kept", async ({
    page,
  }) => {
    await openBotHome(page, "tasks");
    await expect(page.getByRole("complementary", { name: "Iris: Tasks" })).toBeVisible();
    await page.getByRole("button", { name: "Write to Iris" }).click();
    await expect(page.getByLabel("Message Iris")).toBeFocused();

    await settingsButton(page).click();
    await expect(page.getByRole("complementary", { name: "Iris: Settings" })).toBeVisible();
    await expect(tasksButton(page)).toHaveAttribute("aria-pressed", "false");

    await openBotKnowledge(page, "rules");
    const editor = page.getByRole("textbox", { name: "Rules" });
    await expect(page.getByRole("button", { name: "Back to Knowledge" })).toBeFocused();
    await editor.fill("Never push to main.");
    await home(page).getByRole("button", { name: "Close" }).click();
    await expect(home(page)).toBeHidden();
    // The key opens the card where it was closed.
    await page.keyboard.press(RIGHT_PANEL_SHORTCUT);
    await expect(editor).toHaveValue("Never push to main.");
    // Leaving the field was enough to save it.
    await expect(page.getByText("Rules saved")).toBeVisible();

    await botRow(page, novaId).click();
    await expect(page.getByRole("complementary", { name: "Nova: Tasks" })).toBeVisible();
    await openBotKnowledge(page, "rules");
    await expect(editor).not.toHaveValue(/Never push to main/);

    // So is leaving the Bot, with the keyboard still in the field.
    await botRow(page, irisId).click();
    await openBotKnowledge(page, "rules");
    await editor.fill("Never push to main. Ask first.");
    await page.goBack();
    await expect(page.getByRole("main", { name: "Nova session" })).toBeVisible();
    await botRow(page, irisId).click();
    const knowledge = await openBotSettings(page, "knowledge");
    await expect(knowledge.getByRole("button", { name: /^Rules/ })).toBeVisible();
    await expect(knowledge.locator('[data-slot="bot-home-unsaved"]')).toHaveCount(0);
    await page.reload({ waitUntil: "domcontentloaded" });
    await openBotKnowledge(page, "rules");
    await expect(editor).toHaveValue("Never push to main. Ask first.");
  });

  test("what is typed to one Bot never reaches another, and is there on the way back", async ({
    page,
  }) => {
    await page.getByLabel("Message Iris").fill("Only for Iris");
    await botRow(page, novaId).click();
    await expect(page.getByLabel("Message Nova")).toHaveValue("");
    await page.getByLabel("Message Nova").fill("Only for Nova");
    await botRow(page, irisId).click();
    await expect(page.getByLabel("Message Iris")).toHaveValue("Only for Iris");
    await botRow(page, novaId).click();
    await expect(page.getByLabel("Message Nova")).toHaveValue("Only for Nova");
  });

  test("an idea for the first message is written in the message field, and not sent", async ({
    page,
  }) => {
    await expect(page.getByRole("heading", { name: "What should Iris do?" })).toBeVisible();
    const idea = "Watch Sentry and fix new errors";
    await page.getByRole("group", { name: "Ideas" }).getByRole("button", { name: idea }).click();
    await expect(page.getByLabel("Message Iris")).toHaveValue(idea);
    await expect(page.getByLabel("Message Iris")).toBeFocused();
    await expect(page.locator('[data-slot="bot-user-message"]')).toHaveCount(0);
  });

  test("a slow Bot keeps the card open, and one that is gone has none", async ({ page }) => {
    const goneId = await createBot("Vega", 3);
    await expect(botRow(page, goneId)).toBeVisible({ timeout: 20_000 });
    await tasksButton(page).click();
    const apiProbe = await installApiProbe(page);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(home(page)).toBeVisible();
    await apiProbe.hold(BotsService.method.getBot.path, goneId);
    await apiProbe.hold(BotsService.method.streamBots.path, goneId);
    await botRow(page, goneId).click();
    await expect(page.locator('[data-slot="bot-home-skeleton"]')).toBeVisible();
    await expectBeside(page, 1440 - SIDEBAR, 332);
    await expect.poll(() => apiProbe.held()).toBe(2);

    const owner = await env.owner();
    expect((await owner(BOT_API_PATHS.delete, { botId: goneId })).ok).toBe(true);
    await apiProbe.release();
    await expect(page.getByRole("heading", { name: "This Bot was deleted" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(botPage(page)).toHaveAttribute("data-panel", "none");
    await expect(tasksButton(page)).toHaveCount(0);
    await expect(settingsButton(page)).toHaveCount(0);
    await expect.poll(async () => (await box(conversation(page))).width).toBe(1440 - SIDEBAR - 16);

    // It was only out of place there: the next Bot has it open again.
    await botRow(page, irisId).click();
    await expect(page.getByRole("complementary", { name: "Iris: Tasks" })).toBeVisible();
  });

  test("a Bot is deleted from its row, after one question", async ({ page }) => {
    const lyraId = await createBot("Lyra", 4);
    const row = botRow(page, lyraId);
    await row.click({ button: "right", timeout: 20_000 });
    await page.getByRole("menuitem", { name: /^Delete/ }).click();
    const question = page.getByRole("alertdialog", { name: "Delete Lyra?" });
    await expect(question).toContainText("Its Tasks are assigned to you.");
    await question.getByRole("button", { name: "Cancel" }).click();
    await expect(row).toBeVisible();

    await row.click();
    await expect(page.getByRole("main", { name: "Lyra session" })).toBeVisible();
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Delete/ }).click();
    await question.getByRole("button", { name: "Delete Bot" }).click();
    await expect(row).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByText("Deleted Lyra")).toBeVisible();
    // Home leads on to a Bot that is still there.
    await expect(page).toHaveURL(/\/bots\/bot_/);
    await expect(page).not.toHaveURL(new RegExp(lyraId));
    await expect(botRow(page, irisId)).toBeVisible();
  });
});
