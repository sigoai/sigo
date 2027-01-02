import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import {
  BOT_CONVERSATION_PROTOCOL_VERSION,
  createBotResponseSchema,
} from "../../contexts/bots/src/contract.ts";
import { botReadSnapshotPath } from "../../contexts/cloud-environments/src/contract.ts";
import { BotsService } from "../../packages/daemon-protocol/src/index.ts";
import { installApiProbe } from "./api-probe.ts";
import { botHomeToggle, openBotAbout, openBotHome } from "./bot-home.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { botWithMainSchema } from "./proto-backend/bot-read.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";
import { isolatedCore, space, writeSpaces } from "./workbench-route-fixture.ts";

// SIGO-370 end-to-end verification against an isolated herdr-core and real Host daemon
// (bots.sqlite + on-disk SOUL.md/MEMORY.md).
// Covers:
// - DeskShell sidebar Bots empty state, single-line rows, Paused N folding, Hide from sidebar, and Show hidden Bots
// - DeskBotNew single-screen dialog via sidebar `+` and Cmd+K -> New Bot, halftone avatar cycling, and the first page
// - DeskBotChat live streaming reply, persistence across reload, untainted MEMORY.md update receipt inside collapsed
//   "Worked for ..." activity summary, viewing/editing/importing SOUL.md & MEMORY.md
// - Multi-device read/unread bold synchronization across two independent BrowserContexts (zero unread dots)
// - Bot pause/resume and confirmed deletion removing bots.sqlite rows and on-disk Bot files

const hc = process.env.SIGO_TEST_HC;
const captureDir = process.env.SIGO_BOTS_CAPTURE_DIR;

const sidebarOf = (page: Page) => page.getByRole("complementary", { name: "Sidebar" });

async function openPalette(page: Page) {
  await sidebarOf(page).getByRole("button", { name: "Search", exact: true }).click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  return palette;
}

async function setTheme(page: Page, theme: "dark" | "light") {
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate((next) => {
    localStorage.setItem("sigo.theme", next);
    document.documentElement.dataset.theme = next;
    document.documentElement.style.colorScheme = next;
  }, theme);
  await page.waitForTimeout(150);
}

async function capturePair(page: Page, name: string) {
  if (!captureDir) return;
  mkdirSync(captureDir, { recursive: true });
  await setTheme(page, "dark");
  await page.screenshot({ path: join(captureDir, `${name}.dark.png`) });
  await setTheme(page, "light");
  await page.screenshot({ path: join(captureDir, `${name}.light.png`) });
  await setTheme(page, "dark");
}

test.describe("Bots (SIGO-370)", () => {
  test.skip(!hc, "Requires SIGO_TEST_HC pointing to an isolated herdr-core binary");
  test.setTimeout(90_000);

  test("Bot conversation distinguishes protocol, response, connection, and missing Bot failures", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sigo-bot-protocol-e2e-");
    const socket = join(root, "core.sock");
    const core = isolatedCore(root, socket);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    });
    let localEnv: BrowserBotEnvironment | undefined;
    try {
      core.start();
      const env = await startBrowserBotEnvironment({ browser, root, coreSocket: socket });
      localEnv = env;
      const owner = await localEnv.owner();
      const created = createBotResponseSchema.parse(
        await (
          await owner(BOT_API_PATHS.create, {
            name: "Iris",
            preset: "blank",
            avatar: { seed: 1, tone: 1 },
          })
        ).json(),
      );
      const botId = created.bot.id;
      const conversation = botWithMainSchema.parse(
        await (
          await owner(BOT_API_PATHS.get, {
            botId,
            protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
          })
        ).json(),
      );
      const { pausedAt: _pausedAt, ...bot } = conversation.bot;
      // Protocol version 1 kept reply text outside `parts`.
      const legacyReply = {
        kind: "assistant_message",
        id: "legacy-reply",
        botId,
        conversationId: bot.ownerConversationId,
        seq: conversation.items.length + 1,
        turnId: "legacy-turn",
        createdAt: bot.createdAt,
        payloadJson: JSON.stringify({ text: "Old reply" }),
      };
      const { getBot, getBotConversation, streamBots } = BotsService.method;
      const openFailing = async (status: number, value: object, path = getBot.path) => {
        const failing = await context.newPage();
        await env.signIn(failing);
        // Without the saved copy on the Service, a failed read has nothing to fall back to.
        await failing.route(`**${botReadSnapshotPath(env.environmentId, botId)}`, (route) =>
          route.fulfill({ status: 404 }),
        );
        const apiProbe = await installApiProbe(failing, {
          rejectResponses: [
            { path, status, value, repeat: true },
            {
              path: streamBots.path,
              match: botId,
              status: 503,
              value: { error: "computer_unavailable" },
              repeat: true,
            },
          ],
        });
        await failing.goto(env.botHref(botId));
        return { failing, apiProbe };
      };
      const unavailable = [503, { error: "computer_unavailable" }] as const;
      const cases = [
        ["updateNeeded", "Update Sigo to talk to this Bot", 200, { protocolVersion: 1, bot }],
        // The Bot reads well, and its Main conversation holds an item that this version cannot read.
        [
          "notLoaded",
          "This conversation did not load",
          200,
          { items: [legacyReply] },
          getBotConversation.path,
        ],
        ["notLoaded", "This conversation did not load", ...unavailable],
        ["deleted", "This Bot was deleted", 404, { error: "bot_not_found" }],
      ] as const;
      for (const [kind, title, status, value, path] of cases) {
        const { failing: page } = await openFailing(status, value, path);
        await expect(page.getByRole("heading", { name: title })).toBeVisible();
        await expect(sidebarOf(page).getByRole("link", { name: "Iris" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(
          kind === "deleted" ? 0 : 1,
        );
        // There is no Bot to show anything of, so its name does not stand over the conversation either.
        await expect(page.locator('[data-slot="bot-page"]')).toHaveAttribute("data-panel", "none");
        await expect(botHomeToggle(page)).toHaveCount(0);
        if (process.env.SIGO_DESIGN_SHOTS) {
          for (const theme of ["dark", "light"] as const) {
            await setTheme(page, theme);
            await recordDesignShot(page, {
              board: "DeskBotChat",
              state: { platform: "web", panel: "closed", state: kind },
              theme,
            });
          }
        }
        await page.close();
      }
      const { failing: recovering, apiProbe } = await openFailing(...unavailable);
      await expect(
        recovering.getByRole("heading", { name: "This conversation did not load" }),
      ).toBeVisible();
      await apiProbe.stopRejecting();
      await recovering.getByRole("button", { name: "Try again" }).click();
      await expect(recovering.getByRole("main", { name: "Iris session" })).toBeVisible();
      await expect(botHomeToggle(recovering)).toBeVisible();
    } finally {
      await context.close();
      await localEnv?.dispose();
      core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("Bots vertical slice: create Bot with simplified dialog, chat with ideas and Knowledge editing, sidebar folding/hide, and delete", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sigo-bots-e2e-");
    const socket = join(root, "core.sock");
    const core = isolatedCore(root, socket);
    let localEnv: BrowserBotEnvironment | undefined;

    const contextA = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      ...((captureDir || process.env.SIGO_DESIGN_SHOTS) && { deviceScaleFactor: 2 }),
    });
    const contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    try {
      const terminals = core.start();
      await writeSpaces(socket, [space("sp-work", "sigo", terminals.shell)]);

      localEnv = await startBrowserBotEnvironment({
        browser,
        root,
        coreSocket: socket,
        scriptedCodingAgent: true,
      });
      await localEnv.signIn(pageA);
      await localEnv.signIn(pageB);

      await pageA.emulateMedia({ colorScheme: "dark" });
      await pageA.goto(localEnv.href, { waitUntil: "domcontentloaded" });
      await setTheme(pageA, "dark");

      // 1. DeskShell empty Bots section: shows "+ New Bot" row.
      const sidebarA = sidebarOf(pageA);
      const emptyNewBot = sidebarA.locator('[data-slot="bots-empty-new"]');
      await expect(emptyNewBot).toBeVisible({ timeout: 20_000 });
      await expect(emptyNewBot).toContainText("New Bot");
      await capturePair(pageA, "DeskShell__bots-empty");

      // 2. Open DeskBotNew via command palette -> New Bot, verify simplified dialog & dismissal (Cancel + Esc), then reopen via the empty Bot row.
      let palette = await openPalette(pageA);
      await palette.getByRole("combobox").fill("New Bot");
      await palette.getByRole("option", { name: /New Bot/ }).click();
      const dialog = pageA.locator('[data-slot="new-bot-dialog"]');
      await expect(dialog).toBeVisible();

      // Legacy template chips, responsibility input, agent selector and import input must not exist.
      await expect(dialog.getByRole("radiogroup", { name: "Templates" })).toHaveCount(0);
      await expect(dialog.locator('[data-slot="bot-preset-chip"]')).toHaveCount(0);
      await expect(dialog.getByLabel(/What it does/i)).toHaveCount(0);
      await expect(dialog.locator('[data-slot="bot-agent-selector"]')).toHaveCount(0);
      await expect(dialog.locator('[data-slot="bot-import-input"]')).toHaveCount(0);

      // Legacy terminology must not appear anywhere in the dialog.
      await expect(dialog).not.toContainText(
        /Cloud environment|Free trial|this month|free forever/i,
      );

      // Dismiss with Cancel, reopen via the empty Bot row, dismiss with Escape, reopen once more.
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();

      await emptyNewBot.click();
      await expect(dialog).toBeVisible();
      await pageA.keyboard.press("Escape");
      await expect(dialog).toBeHidden();

      await emptyNewBot.click();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel("Name")).toBeFocused();
      await capturePair(pageA, "DeskBotNew__dialog");

      // Verify the menu of the Computer row and default Name + Create disabled when Name is empty.
      await dialog.getByRole("button", { name: /^Computer: / }).click();
      await expect(
        pageA.getByRole("menuitemradio", { name: /While it is awake/, checked: true }),
      ).toBeVisible();
      const cloudPlace = pageA.getByRole("menuitemradio", {
        name: /^Cloud computer/,
        checked: false,
      });
      await expect(cloudPlace).toBeDisabled();
      await expect(cloudPlace).toContainText("Not on Free");
      await expect(pageA.locator('[data-slot="new-bot-upgrade-link"]')).toHaveText(
        "Upgrade to Pro\u2026",
      );
      await pageA.keyboard.press("Escape");
      await expect(cloudPlace).toBeHidden();
      await expect(dialog).toBeVisible();

      const nameInput = dialog.getByLabel("Name");
      await expect(nameInput).toHaveValue("Nova");
      await nameInput.fill("   ");
      await expect(dialog.getByRole("button", { name: /^Create/ })).toBeDisabled();

      // Cycle halftone avatar and verify SVG path/tone updates without emoji.
      const avatarEl = dialog.locator('[data-slot="bot-avatar"]');
      const initialTone = await avatarEl.getAttribute("data-tone");
      const initialPath = await avatarEl.locator("path").getAttribute("d");
      await dialog.getByRole("button", { name: "Change avatar" }).click();
      const nextTone = await avatarEl.getAttribute("data-tone");
      const nextPath = await avatarEl.locator("path").getAttribute("d");
      expect(nextTone).not.toBe(initialTone);
      expect(nextPath).not.toBe(initialPath);

      // Customize name and submit -> lands directly in the Bot's single continuous conversation.
      await nameInput.fill("PR Shipper");
      await expect(dialog.getByRole("button", { name: /^Create/ })).toBeEnabled();
      await dialog.getByRole("button", { name: /^Create/ }).click();
      await expect(dialog).toBeHidden();
      await expect(pageA).toHaveURL(/\/computers\/[^/]+\/bots\/bot_[a-f0-9]+(?:\?|$)/);

      const botIdMatch = /\/bots\/(bot_[a-f0-9]+)(?:\?|$)/.exec(pageA.url());
      expect(botIdMatch).not.toBeNull();
      const botId = botIdMatch![1]!;
      const botDir = join(root, "state", "bots", botId);
      expect(existsSync(join(botDir, "SOUL.md"))).toBe(true);
      expect(existsSync(join(botDir, "MEMORY.md"))).toBe(true);
      expect(readFileSync(join(botDir, "SOUL.md"), "utf8")).toContain("# PR Shipper");

      // Sidebar now shows single-line Bot row with halftone avatar, name, tooltip preview, and zero unread dots.
      const botRowA = sidebarA.locator(`[data-slot="bot-row"][data-bot-id="${botId}"]`);
      await expect(botRowA).toBeVisible();
      await expect(botRowA).toContainText("PR Shipper");
      const tooltipPreview = await botRowA.getAttribute("title");
      expect(tooltipPreview && tooltipPreview.length > 0).toBe(true);
      expect(await botRowA.locator('[data-slot="bot-avatar"]').count()).toBe(1);

      // 2b. Newly created Bot conversation shows the DeskBotNew first page: one question and 3 ideas.
      const firstPage = pageA.locator('[data-slot="bot-first-page"]');
      await expect(
        firstPage.getByRole("heading", { name: "What should PR Shipper do?" }),
      ).toBeVisible();
      const ideas = firstPage.getByRole("group", { name: "Ideas" }).getByRole("button");
      await expect(ideas).toHaveText([
        "Take my Linear issues and open pull requests",
        "Watch Sentry and fix new errors",
        "Check pull requests against their issues",
      ]);

      await setTheme(pageA, "dark");
      await recordDesignShot(pageA, {
        board: "DeskBotNew",
        state: { platform: "desktop", state: "first" },
        theme: "dark",
      });
      await setTheme(pageA, "light");
      await recordDesignShot(pageA, {
        board: "DeskBotNew",
        state: { platform: "desktop", state: "first" },
        theme: "light",
      });
      await setTheme(pageA, "dark");
      await capturePair(pageA, "DeskBotNew__first");

      // An idea is written in the message field, where it can still be changed. The first message ends the first page.
      const composer = pageA.getByLabel("Message PR Shipper");
      await ideas.first().click();
      await expect(composer).toHaveValue("Take my Linear issues and open pull requests");
      await expect(composer).toBeFocused();
      const firstText = "Take my Linear issues and open pull requests with evidence";
      await composer.fill(firstText);
      await composer.press("Enter");
      await expect(pageA.locator('[data-slot="bot-user-message"]').first()).toContainText(
        firstText,
      );
      await expect(firstPage).toHaveCount(0);
      await expect(pageA.locator('[data-slot="bot-assistant-message"]').last()).toContainText(
        `PR Shipper received: "${firstText}"`,
        { timeout: 15_000 },
      );

      await pageA.reload({ waitUntil: "domcontentloaded" });
      await expect(pageA.locator('[data-slot="bot-user-message"]').first()).toContainText(
        firstText,
        { timeout: 15_000 },
      );
      await expect(firstPage).toHaveCount(0);

      // 3. Send a regular follow-up message and verify live reply + persistence.
      await composer.fill("Check the latest PR status.");
      // Words can be written before the computer is reached again, and sent from then on.
      await expect(pageA.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      await composer.press("Enter");
      await expect(pageA.locator('[data-slot="bot-user-message"]').last()).toContainText(
        "Check the latest PR status.",
      );
      await expect(pageA.locator('[data-slot="bot-assistant-message"]').last()).toContainText(
        'PR Shipper received: "Check the latest PR status."',
        { timeout: 15_000 },
      );

      // 4. Send a memory-updating user message -> real bot_update_memory tool writes MEMORY.md and records
      // a memory receipt, which stands in the conversation as "Remembered: ...".
      await composer.fill("Remember: Always prefer pnpm over npm in this repo.");
      await composer.press("Enter");
      await expect(pageA.locator('[data-slot="bot-assistant-message"]').last()).toContainText(
        "saved that to MEMORY.md",
        { timeout: 15_000 },
      );
      const remembered = pageA.locator('[data-slot="bot-memory-change"]').last();
      await expect(remembered).toContainText("Always prefer pnpm over npm in this repo.", {
        timeout: 15_000,
      });
      await capturePair(pageA, "DeskBotChat__panel-closed");

      // Reload and confirm conversation history + the receipt persist from bots.sqlite.
      await pageA.reload({ waitUntil: "domcontentloaded" });
      await expect(remembered).toBeVisible({ timeout: 15_000 });
      await expect(pageA.locator('[data-slot="bot-assistant-message"]').last()).toContainText(
        "saved that to MEMORY.md",
      );

      // 5. The words of the receipt open About -> Memory, which has the updated note of MEMORY.md.
      const homePanel = pageA.locator('[data-slot="bot-home-panel"]');
      await remembered.getByRole("button").first().click();
      const editor = homePanel.locator('[data-slot="bot-document-editor"]');
      await expect(editor).toHaveValue(/Always prefer pnpm over npm in this repo\./);
      await homePanel.getByRole("button", { name: "Back to About" }).click();
      await capturePair(pageA, "DeskBotChat__panel-about");

      // Edit the Rules, which leaving the page saves to SOUL.md.
      await homePanel.locator('[data-slot="bot-rules-row"]').click();
      await editor.fill(`${await editor.inputValue()}\n- Keep PR diffs concise.\n`);
      await homePanel.getByRole("button", { name: "Back to About" }).click();
      await expect
        .poll(() => readFileSync(join(botDir, "SOUL.md"), "utf8"))
        .toContain("Keep PR diffs concise.");

      // Undo takes the note out of MEMORY.md again, and the line says so.
      await remembered.getByRole("button", { name: /^Undo: / }).click();
      await expect(remembered).toContainText("Undone: Always prefer pnpm");
      await expect(remembered.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
      await expect
        .poll(() => readFileSync(join(botDir, "MEMORY.md"), "utf8"))
        .not.toContain("Always prefer pnpm over npm in this repo.");

      // The Bot row hides just this Bot. Its section menu brings it back.
      await botRowA.click({ button: "right" });
      await expect(pageA.getByRole("menuitem")).toHaveText([
        "New Bot",
        "Hide from sidebar",
        "Delete…",
      ]);
      await pageA.getByRole("menuitem", { name: "Delete…" }).click();
      await expect(pageA.getByRole("alertdialog")).toContainText("Delete PR Shipper?");
      await pageA.getByRole("button", { name: "Cancel" }).click();
      await botRowA.click({ button: "right" });
      await pageA.getByRole("menuitem", { name: "Hide from sidebar" }).click();
      await expect(botRowA).toHaveCount(0);
      await pageA.reload();
      await expect(sidebarA.locator('[data-slot="bots-empty-new"]')).toBeVisible();
      await expect(botRowA).toHaveCount(0);
      await sidebarA.getByText("Bots", { exact: true }).click({ button: "right" });
      await pageA.getByRole("menuitem", { name: "Show hidden Bots" }).click();
      await expect(botRowA).toBeVisible();

      // 6. Multi-device read/unread synchronization (two independent BrowserContexts, bold title only, zero unread dots).
      // Open the computer on pageA so PR Shipper is not currently open there.
      await sidebarA.locator('[data-slot="computer-branch"]').getByRole("link").first().click();
      await expect(botRowA).not.toHaveAttribute("aria-current", "page");
      await capturePair(pageA, "DeskShell__bots-populated");

      // Open the computer page on device B and send a message via the local owner API to trigger a new unread Bot reply.
      await pageB.goto(localEnv.href, { waitUntil: "domcontentloaded" });
      const sidebarB = sidebarOf(pageB);
      const botRowB = sidebarB.locator(`[data-slot="bot-row"][data-bot-id="${botId}"]`);
      await expect(botRowB).toBeVisible({ timeout: 20_000 });

      const owner = await localEnv.owner();
      const sendRes = await owner("/api/bots/message", {
        botId,
        conversationId: botId,
        text: "Ping from another device",
        operationId: "op_multi_device_1",
      });
      expect(sendRes.status).toBe(200);

      // Both device A and device B mark the Bot row unread (bold title via data-unread="true").
      await expect(botRowA).toHaveAttribute("data-unread", "true", { timeout: 15_000 });
      await expect(botRowB).toHaveAttribute("data-unread", "true", { timeout: 15_000 });

      // Opening the Bot on device A syncs read state across both devices.
      await botRowA.click();
      await expect(botRowA).toHaveAttribute("data-unread", "false", { timeout: 15_000 });
      await expect(botRowB).toHaveAttribute("data-unread", "false", { timeout: 15_000 });

      // 7. Pause Bot: currently open paused Bot stays visible; navigating away folds it into "Paused 1".
      // Bot home open state persists across Workspaces <-> Bot navigation via sigo:bot-home-rail-open.
      await expect(homePanel).toBeVisible();
      await openBotHome(pageA, "settings");
      await homePanel.locator('[data-slot="bot-pause-button"]').click();
      await expect(pageA.getByText("PR Shipper is paused")).toBeVisible({ timeout: 10_000 });
      // Currently open paused Bot is NOT folded into "Paused 1".
      await expect(botRowA).toBeVisible();
      await expect(sidebarA.locator('[data-slot="bots-paused-toggle"]')).toHaveCount(0);

      // Navigate away -> paused Bot with nothing pending folds into "Paused 1".
      await sidebarA.locator('[data-slot="computer-branch"]').getByRole("link").first().click();
      const pausedToggle = sidebarA.locator('[data-slot="bots-paused-toggle"]');
      await expect(pausedToggle).toBeVisible({ timeout: 10_000 });
      await expect(pausedToggle).toContainText("Paused 1");
      await expect(botRowA).toBeHidden();

      // Expand "Paused 1" and click Bot to reopen it -> immediately leaves the fold.
      await pausedToggle.click();
      await expect(botRowA).toBeVisible();
      await botRowA.click();
      await expect(pageA).toHaveURL(new RegExp(`/bots/${botId}(?:\\?|$)`));
      await expect(sidebarA.locator('[data-slot="bots-paused-toggle"]')).toHaveCount(0);

      // 9. Delete Bot via confirmation dialog -> removes Bot from sidebar, leaves its page, and deletes files on disk.
      await expect(homePanel).toBeVisible();
      await openBotHome(pageA, "settings");
      await homePanel.locator('[data-slot="bot-delete-button"]').click();
      const confirmDialog = pageA.getByRole("alertdialog");
      await expect(confirmDialog).toBeVisible();
      await confirmDialog.getByRole("button", { name: "Delete" }).click();

      await expect(pageA).not.toHaveURL(/\/bots\//, { timeout: 15_000 });
      // The browser leaves the deleted Bot for the workbench.
      await pageA.goto(localEnv.href);
      await expect(sidebarA.locator('[data-slot="bots-empty-new"]')).toBeVisible({
        timeout: 15_000,
      });
      await expect(sidebarB.locator('[data-slot="bots-empty-new"]')).toBeVisible({
        timeout: 15_000,
      });
      expect(existsSync(botDir)).toBe(false);
    } finally {
      await contextA.close();
      await contextB.close();
      await localEnv?.dispose();
      try {
        core.stop();
      } catch {
        // Core may already have exited during cleanup.
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test.describe("Bot Rules and Memory import (SIGO-644)", () => {
  test.skip(!hc, "Requires SIGO_TEST_HC pointing to an isolated herdr-core binary");
  test.setTimeout(90_000);

  test("imports SOUL.md and MEMORY.md in Rules and Memory and rejects AGENTS.md", async ({
    browser,
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-bot-knowledge-import-");
    const socket = join(root, "core.sock");
    const core = isolatedCore(root, socket);
    let localEnv: BrowserBotEnvironment | undefined;

    try {
      const terminals = core.start();
      await writeSpaces(socket, [space("sp-work", "sigo", terminals.shell)]);

      localEnv = await startBrowserBotEnvironment({ browser, root, coreSocket: socket });
      await localEnv.signIn(page);
      await page.goto(localEnv.href, { waitUntil: "domcontentloaded" });

      const owner = await localEnv.owner();
      const createRes = await owner("/api/bots/create", {
        name: "Knowledge Bot",
        preset: "blank",
        avatar: { seed: 3, tone: 2 },
      });
      expect(createRes.status).toBe(200);
      const { bot } = z.object({ bot: z.object({ id: z.string() }) }).parse(await createRes.json());
      const botDir = join(root, "state", "bots", bot.id);

      const sidebar = sidebarOf(page);
      const botRow = sidebar.locator(`[data-slot="bot-row"][data-bot-id="${bot.id}"]`);
      await expect(botRow).toBeVisible({ timeout: 20_000 });
      await botRow.click();

      const homePanel = await openBotAbout(page, "rules");
      const editor = homePanel.locator('[data-slot="bot-document-editor"]');

      // Prepare local markdown files for import.
      const importDir = join(root, "imports");
      mkdirSync(importDir, { recursive: true });
      const soulFile = join(importDir, "soul.md");
      const memoryFile = join(importDir, "MEMORY.md");
      const agentsFile = join(importDir, "AGENTS.md");
      const soulContent = "# Imported Soul\nAlways keep pull requests focused and tested.\n";
      const memoryContent = "# Imported Memory\n- Prefer pnpm over npm.\n";
      writeFileSync(soulFile, soulContent, "utf8");
      writeFileSync(memoryFile, memoryContent, "utf8");
      writeFileSync(agentsFile, "# Repo Agents\nDo not import into a Bot.\n", "utf8");

      // Import SOUL.md (lowercase) and MEMORY.md together from the menu of Rules.
      const chooser = page.waitForEvent("filechooser");
      await homePanel.getByRole("button", { name: "More for Rules" }).click();
      await page.locator('[data-slot="bot-materials-import-button"]').click();
      await (await chooser).setFiles([soulFile, memoryFile]);

      await expect(page.getByText("Imported 2 files")).toBeVisible({ timeout: 10_000 });

      // Both files are persisted on disk through the existing save path.
      await expect
        .poll(() => readFileSync(join(botDir, "SOUL.md"), "utf8"))
        .toContain("Always keep pull requests focused and tested.");
      await expect
        .poll(() => readFileSync(join(botDir, "MEMORY.md"), "utf8"))
        .toContain("Prefer pnpm over npm.");

      // Imported content is immediately visible and editable on the page.
      await expect(editor).toHaveValue(soulContent);
      const editedSoul = `${soulContent}- Verified editable after import.\n`;
      await editor.fill(editedSoul);
      await homePanel.getByRole("button", { name: "Back to About" }).click();
      await expect
        .poll(() => readFileSync(join(botDir, "SOUL.md"), "utf8"))
        .toContain("Verified editable after import.");

      await homePanel.locator('[data-slot="bot-memory-row"]').click();
      await expect(editor).toHaveValue(memoryContent);

      // Importing AGENTS.md is rejected with a user-visible toast and leaves disk files untouched.
      await homePanel.locator('[data-slot="bot-materials-import-input"]').setInputFiles(agentsFile);
      await expect(
        page.getByText("Rejected AGENTS.md. Only SOUL.md and MEMORY.md can be imported."),
      ).toBeVisible({ timeout: 10_000 });
      expect(existsSync(join(botDir, "AGENTS.md"))).toBe(false);
      expect(readFileSync(join(botDir, "SOUL.md"), "utf8")).toBe(editedSoul);
      expect(readFileSync(join(botDir, "MEMORY.md"), "utf8")).toBe(memoryContent);

      // Reload confirms that the imported text and the open Bot home persist cleanly.
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(homePanel).toBeVisible();
      await openBotAbout(page, "memory");
      await expect(editor).toHaveValue(memoryContent);
    } finally {
      await localEnv?.dispose();
      try {
        core.stop();
      } catch {
        // Core may already have exited during cleanup.
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
});
