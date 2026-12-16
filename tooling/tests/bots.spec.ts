import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import {
  BOT_API_PATHS,
  BOT_CONVERSATION_PROTOCOL_VERSION,
  botReplyText,
  createBotResponseSchema,
  getBotResponseSchema,
} from "../../contexts/bots/src/contract.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { isolatedCore, space, writeSpaces } from "./workbench-route-fixture.ts";

// SIGO-370 end-to-end verification against an isolated herdr-core and real Host daemon
// (bots.sqlite + pi-engine.sqlite + on-disk SOUL.md/MEMORY.md).
// Covers:
// - DeskShell sidebar Bots empty state, single-line rows, Paused N folding, Hide from sidebar, and Cmd+K restore
// - DeskBotNew single-screen dialog via sidebar `+` and Cmd+K -> New Bot, 4 presets, halftone avatar cycling, file imports
// - DeskBotChat live streaming reply, persistence across reload, untainted MEMORY.md update receipt inside collapsed
//   "Worked for ..." activity summary, Materials tab viewing/editing SOUL.md & MEMORY.md
// - Multi-device read/unread bold synchronization across two independent BrowserContexts (zero unread dots)
// - Bot pause/resume and confirmed deletion removing bots.sqlite rows and on-disk Bot files

const hc = process.env.SIGO_TEST_HC;
const captureDir = process.env.SIGO_BOTS_CAPTURE_DIR;

const sidebarOf = (page: Page) => page.getByRole("complementary", { name: "Sidebar" });

async function openPalette(page: Page) {
  await sidebarOf(page).getByRole("button", { name: "Jump to terminal or Space" }).click();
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
    const page = await context.newPage();
    let localEnv: LocalEnvironment | undefined;
    try {
      core.start();
      localEnv = await startLocalEnvironment({ root, coreSocket: socket });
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
      const conversation = getBotResponseSchema.parse(
        await (
          await owner(BOT_API_PATHS.get, {
            botId,
            protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
          })
        ).json(),
      );
      const legacyItems: unknown[] = [];
      for (const item of conversation.items) {
        if (item.kind === "assistant_message") {
          const { parts, ...reply } = item;
          legacyItems.push({ ...reply, text: botReplyText(parts) });
        } else {
          legacyItems.push(item);
        }
      }
      const legacyConversation = { ...conversation, items: legacyItems };
      let failure: "incompatible" | "invalid" | "missing" | "connection" | "none" = "incompatible";
      const interceptBotCall = (
        path: string,
        body: unknown,
      ): { status: number; json: unknown } | null => {
        if (path === BOT_API_PATHS.get) {
          expect(body).toMatchObject({
            botId,
            protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
          });
          switch (failure) {
            case "incompatible":
              return { status: 200, json: legacyConversation };
            case "invalid":
              return {
                status: 200,
                json: { ...legacyConversation, protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION },
              };
            case "missing":
              return { status: 404, json: { error: "bot_not_found" } };
            case "connection":
              return { status: 503, json: { error: "computer_unavailable" } };
            case "none":
              return null;
          }
        }
        if (path === BOT_API_PATHS.stream) {
          return failure === "none"
            ? null
            : { status: 503, json: { error: "computer_unavailable" } };
        }
        return null;
      };
      // Intercept both direct HTTP routes (legacy oRPC) and channel-worker MessagePort requests (proto mux).
      await page.exposeFunction("__sigoInterceptBotRequest", interceptBotCall);
      await page.addInitScript(
        ([getPath, streamPath]) => {
          const nativePost = MessagePort.prototype.postMessage;
          const encoder = new TextEncoder();
          Reflect.set(
            MessagePort.prototype,
            "postMessage",
            function (
              this: MessagePort,
              data: unknown,
              transfer?: Transferable[] | StructuredSerializeOptions,
            ) {
              const forward = () => {
                if (Array.isArray(transfer)) nativePost.call(this, data, { transfer });
                else nativePost.call(this, data, transfer);
              };
              if (
                !data ||
                typeof data !== "object" ||
                !("kind" in data) ||
                data.kind !== "request" ||
                !("path" in data) ||
                (data.path !== getPath && data.path !== streamPath)
              ) {
                return forward();
              }
              const peer = (Array.isArray(transfer) ? transfer : transfer?.transfer)?.[0];
              if (!(peer instanceof MessagePort)) return forward();
              const reqPath = data.path;
              const reqBody = "body" in data ? data.body : undefined;
              const intercept = Reflect.get(globalThis, "__sigoInterceptBotRequest") as
                | ((
                    path: string,
                    body: unknown,
                  ) => Promise<{ status: number; json: unknown } | null>)
                | undefined;
              if (!intercept) return forward();
              void intercept(reqPath, reqBody).then((reply) => {
                if (!reply) {
                  forward();
                  return;
                }
                const payload = encoder.encode(JSON.stringify(reply.json));
                let delivered = false;
                peer.addEventListener("message", ({ data: msg }: MessageEvent<unknown>) => {
                  if (!msg || typeof msg !== "object" || !("kind" in msg)) return;
                  if (msg.kind === "pull" && !delivered) {
                    delivered = true;
                    const buffer = payload.slice().buffer;
                    nativePost.call(peer, { kind: "data", bytes: buffer }, { transfer: [buffer] });
                    nativePost.call(peer, { kind: "end" }, {});
                    peer.close();
                  } else if (msg.kind === "cancel") {
                    delivered = true;
                    peer.close();
                  }
                });
                peer.start();
                nativePost.call(peer, { kind: "sent" }, {});
                nativePost.call(
                  peer,
                  {
                    kind: "head",
                    status: reply.status,
                    headers: { "content-type": "application/json" },
                  },
                  {},
                );
              });
            },
          );
        },
        [BOT_API_PATHS.get, BOT_API_PATHS.stream] as const,
      );
      await page.route(`**${BOT_API_PATHS.get}`, (route) => {
        const reply = interceptBotCall(BOT_API_PATHS.get, route.request().postDataJSON());
        return reply ? route.fulfill({ status: reply.status, json: reply.json }) : route.continue();
      });
      await page.route(`**${BOT_API_PATHS.stream}`, (route) => {
        const reply = interceptBotCall(BOT_API_PATHS.stream, undefined);
        return reply ? route.fulfill({ status: reply.status, json: reply.json }) : route.continue();
      });
      await localEnv.signIn(page);
      const botUrl = `${localEnv.href}/bots/${botId}`;
      const cases = [
        ["incompatible", "Bot conversation is incompatible"],
        ["invalid", "Could not read the Bot conversation"],
        ["connection", "Could not connect to the Bot"],
        ["missing", "Bot is no longer available"],
      ] as const;
      for (const [kind, title] of cases) {
        failure = kind;
        await page.goto(botUrl);
        await expect(page.getByRole("heading", { name: title })).toBeVisible();
        await expect(sidebarOf(page).getByRole("link", { name: "Iris" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(
          kind === "missing" ? 0 : 1,
        );
        // Failed / missing Bot hides the contextual right rail and persistent top-right anchor.
        await expect(page.locator(".workbench-shell")).toHaveAttribute(
          "data-right-rail-profile",
          "none",
        );
        await expect(page.locator(".workbench-shell")).not.toHaveAttribute("data-right-rail");
        await expect(page.locator("[data-right-rail-toggle]")).toHaveCount(0);
        if (process.env.SIGO_DESIGN_SHOTS) {
          for (const theme of ["dark", "light"] as const) {
            await setTheme(page, theme);
            await recordDesignShot(page, {
              board: "DeskBotChat",
              state: { platform: "desktop", panel: "closed", failure: kind },
              theme,
            });
          }
        }
      }
      failure = "connection";
      await page.goto(botUrl);
      await expect(
        page.getByRole("heading", { name: "Could not connect to the Bot" }),
      ).toBeVisible();
      failure = "none";
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByRole("main", { name: "Iris session" })).toBeVisible();
      await expect(page.locator(".workbench-shell")).toHaveAttribute(
        "data-right-rail-profile",
        "bot-home",
      );
      await expect(page.getByRole("button", { name: "Show Bot home" })).toBeVisible();
    } finally {
      await context.close();
      await localEnv?.dispose();
      core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("Bots vertical slice: create Bot with simplified dialog, chat with starters and Materials editing, sidebar folding/hide, and delete", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sigo-bots-e2e-");
    const socket = join(root, "core.sock");
    const core = isolatedCore(root, socket);
    let localEnv: LocalEnvironment | undefined;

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

      localEnv = await startLocalEnvironment({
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

      // 2. Open DeskBotNew via command palette -> New Bot, verify simplified dialog & dismissal (Close + Esc), then reopen via sidebar `+`.
      let palette = await openPalette(pageA);
      await palette.getByRole("combobox").fill("New Bot");
      await palette.getByRole("option", { name: /New Bot/ }).click();
      const dialog = pageA.locator('[data-slot="new-bot-dialog"]');
      await expect(dialog).toBeVisible();

      // Legacy template chips, responsibility input, agent selector, import input, and Cancel must not exist.
      await expect(dialog.getByRole("radiogroup", { name: "Templates" })).toHaveCount(0);
      await expect(dialog.locator('[data-slot="bot-preset-chip"]')).toHaveCount(0);
      await expect(dialog.getByLabel(/What it does/i)).toHaveCount(0);
      await expect(dialog.locator('[data-slot="bot-agent-selector"]')).toHaveCount(0);
      await expect(dialog.locator('[data-slot="bot-import-input"]')).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: "Cancel" })).toHaveCount(0);

      // Legacy terminology must not appear anywhere in the dialog.
      await expect(dialog).not.toContainText(
        /Cloud environment|Free trial|this month|free forever/i,
      );

      // Dismiss with header Close button, reopen via sidebar `+`, dismiss with Escape, reopen once more.
      await dialog.getByRole("button", { name: "Close" }).click();
      await expect(dialog).toBeHidden();

      await sidebarA.locator('[data-slot="bots-add-button"]').click();
      await expect(dialog).toBeVisible();
      await pageA.keyboard.press("Escape");
      await expect(dialog).toBeHidden();

      await sidebarA.locator('[data-slot="bots-add-button"]').click();
      await expect(dialog).toBeVisible();
      await capturePair(pageA, "DeskBotNew__dialog");

      // Verify Runs on radiogroup accessibility and default Name + Create disabled when Name is empty.
      const runsOn = dialog.getByRole("radiogroup", { name: "Runs on" });
      await expect(runsOn).toBeVisible();
      await expect(runsOn.getByRole("radio", { name: /Local/ })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(runsOn.getByRole("radio", { name: /Cloud computer/ })).toHaveAttribute(
        "aria-checked",
        "false",
      );
      await expect(runsOn.getByRole("radio", { name: /Cloud computer/ })).toBeDisabled();
      await expect(dialog).toContainText("Not on Free");
      await expect(dialog.locator('[data-slot="new-bot-upgrade-link"]')).toHaveText(
        "Upgrade to Pro",
      );

      const nameInput = dialog.getByLabel("Name");
      await expect(nameInput).toHaveValue("Nova");
      await expect(nameInput).toBeFocused();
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
      await expect(pageA).toHaveURL(/\/computers\/[^/]+\/bots\/bot_[a-f0-9]+$/);

      const botIdMatch = /\/bots\/(bot_[a-f0-9]+)$/.exec(pageA.url());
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

      // 2b. Newly created Bot conversation shows DeskBotNew firstMessage state:
      // "New" separator, opening greeting, 3 starters, and default guardrails row with "View".
      const createdSeparator = pageA.getByRole("separator", { name: "New" });
      await expect(createdSeparator).toBeVisible();
      await expect(createdSeparator).toContainText(/^Just created · running on .+/);
      await expect(pageA.locator('[data-slot="bot-assistant-message"]').first()).toContainText(
        "I am PR Shipper. What should I take on? Pick a starter, or just tell me in your own words.",
      );
      const startersGroup = pageA.getByRole("group", { name: "Starters" });
      await expect(startersGroup).toBeVisible();
      await expect(startersGroup.getByRole("button")).toHaveCount(3);
      const firstStarterText = "Take issues assigned to me and open PRs with evidence";
      await expect(startersGroup.getByRole("button", { name: firstStarterText })).toBeVisible();
      await expect(
        startersGroup.getByRole("button", {
          name: "Watch Sentry and fix new errors on a branch",
        }),
      ).toBeVisible();
      await expect(
        startersGroup.getByRole("button", { name: "Review PRs against their checklist" }),
      ).toBeVisible();
      const guardrailsLine = pageA.locator('[data-slot="bot-first-message-guardrails"]');
      await expect(guardrailsLine).toContainText(
        "Three guardrails are on by default: merging to main needs your approval, stop at login or 2FA, and a single task session lasts at most 2 hours.",
      );

      await setTheme(pageA, "dark");
      await recordDesignShot(pageA, {
        board: "DeskBotNew",
        state: { platform: "desktop", step: "firstMessage", env: "local" },
        theme: "dark",
      });
      await setTheme(pageA, "light");
      await recordDesignShot(pageA, {
        board: "DeskBotNew",
        state: { platform: "desktop", step: "firstMessage", env: "local" },
        theme: "light",
      });
      await setTheme(pageA, "dark");
      await capturePair(pageA, "DeskBotNew__firstMessage");

      // Clicking "View" on the guardrails line opens Bot Home directly in Settings with the Guardrails row.
      await guardrailsLine.getByRole("button", { name: "View" }).click();
      const initialHomePanel = pageA.locator('[data-slot="bot-home-panel"]');
      await expect(initialHomePanel).toBeVisible();
      await expect(initialHomePanel.locator('[data-slot="bot-guardrails-toggle"]')).toBeVisible();
      await pageA.getByRole("button", { name: "Hide Bot home" }).click();
      await expect(initialHomePanel).toBeHidden();

      // Clicking a starter sends it as the first user message and hides starters permanently (including after reload).
      await startersGroup.getByRole("button", { name: firstStarterText }).click();
      await expect(pageA.locator('[data-slot="bot-user-message"]').first()).toContainText(
        firstStarterText,
      );
      await expect(startersGroup).toHaveCount(0);
      await expect(pageA.locator('[data-slot="bot-assistant-message"]').last()).toContainText(
        `PR Shipper received: "${firstStarterText}"`,
        { timeout: 15_000 },
      );

      await pageA.reload({ waitUntil: "domcontentloaded" });
      await expect(pageA.locator('[data-slot="bot-user-message"]').first()).toContainText(
        firstStarterText,
        { timeout: 15_000 },
      );
      await expect(pageA.getByRole("group", { name: "Starters" })).toHaveCount(0);

      // 3. Send a regular follow-up message and verify live reply + persistence.
      const composer = pageA.getByLabel("Message PR Shipper");
      await composer.fill("Check the latest PR status.");
      await composer.press("Enter");
      await expect(pageA.locator('[data-slot="bot-user-message"]').last()).toContainText(
        "Check the latest PR status.",
      );
      await expect(pageA.locator('[data-slot="bot-assistant-message"]').last()).toContainText(
        'PR Shipper received: "Check the latest PR status."',
        { timeout: 15_000 },
      );

      // 4. Send a memory-updating user message -> real bot_update_memory tool writes MEMORY.md and records
      // a memory receipt inside a collapsed "Worked for ..." activity summary.
      await composer.fill("Remember: Always prefer pnpm over npm in this repo.");
      await composer.press("Enter");
      await expect(pageA.locator('[data-slot="bot-assistant-message"]').last()).toContainText(
        "saved that to MEMORY.md",
        { timeout: 15_000 },
      );
      const summary = pageA.locator('[data-slot="bot-activity-summary"]').last();
      await expect(summary).toBeVisible({ timeout: 15_000 });
      await expect(summary).toContainText(/^Worked for /);
      await capturePair(pageA, "DeskBotChat__panel-closed");

      // Expand the collapsed activity summary and confirm memory receipt is displayed.
      await summary.getByRole("button").click();
      await expect(summary.locator('[data-slot="activity-memory_receipt"]')).toBeVisible();
      await expect(summary.locator('[data-slot="activity-memory_receipt"]')).toContainText(
        "Always prefer pnpm over npm in this repo.",
      );

      // Reload and confirm conversation history + activity summary persist from bots.sqlite.
      await pageA.reload({ waitUntil: "domcontentloaded" });
      await expect(pageA.locator('[data-slot="bot-activity-summary"]').last()).toBeVisible({
        timeout: 15_000,
      });
      await expect(pageA.locator('[data-slot="bot-assistant-message"]').last()).toContainText(
        "saved that to MEMORY.md",
      );

      // 5. Open right-hand Bot home panel via floating top Bot name capsule -> Materials reflects MEMORY.md & SOUL.md.
      await pageA.locator('[data-slot="bot-header-capsule"]').click();
      const homePanel = pageA.locator('[data-slot="bot-home-panel"]');
      await expect(homePanel).toBeVisible();
      await expect(homePanel.getByRole("tab", { name: "Materials" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await capturePair(pageA, "DeskBotChat__panel-materials");

      // Inspect MEMORY.md in Materials and confirm it reflects the updated note.
      await homePanel.locator('[data-slot="bot-material-row"][data-doc-kind="memory"]').click();
      await expect(homePanel.locator('[data-slot="bot-document-editor"]')).toHaveValue(
        /Always prefer pnpm over npm in this repo\./,
      );
      await homePanel.getByRole("button", { name: "Back to Materials" }).click();

      // Edit and save SOUL.md in Materials, then verify on disk and after reload.
      await homePanel.locator('[data-slot="bot-material-row"][data-doc-kind="soul"]').click();
      const editor = homePanel.locator('[data-slot="bot-document-editor"]');
      const updatedSoul = `${await editor.inputValue()}\n- Keep PR diffs concise.\n`;
      await editor.fill(updatedSoul);
      await homePanel.getByRole("button", { name: "Save" }).click();
      await expect(
        homePanel.locator('[data-slot="bot-material-row"][data-doc-kind="soul"]'),
      ).toBeVisible();
      expect(readFileSync(join(botDir, "SOUL.md"), "utf8")).toContain("Keep PR diffs concise.");

      // 6. Multi-device read/unread synchronization (two independent BrowserContexts, bold title only, zero unread dots).
      // Navigate pageA back to the workbench space so PR Shipper is not currently open on pageA.
      await sidebarA.locator('[data-slot="space-row"]').filter({ hasText: "sigo" }).click();
      await expect(pageA).not.toHaveURL(/\/bots\//);
      await capturePair(pageA, "DeskShell__bots-populated");

      // Open the workbench on device B and send a message via the local owner API to trigger a new unread Bot reply.
      await pageB.goto(localEnv.href, { waitUntil: "domcontentloaded" });
      const sidebarB = sidebarOf(pageB);
      const botRowB = sidebarB.locator(`[data-slot="bot-row"][data-bot-id="${botId}"]`);
      await expect(botRowB).toBeVisible({ timeout: 20_000 });

      const owner = await localEnv.owner();
      const sendRes = await owner("/api/bots/message", {
        botId,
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
      // Bot home open state persists across Space <-> Bot navigation via sigo:bot-home-rail-open.
      await expect(homePanel).toBeVisible();
      await homePanel.getByRole("button", { name: "Bot settings" }).click();
      await homePanel.getByRole("button", { name: /^More actions for / }).click();
      await pageA.locator('[data-slot="bot-pause-button"]').click();
      await expect(pageA.getByText("PR Shipper is paused")).toBeVisible({ timeout: 10_000 });
      // Currently open paused Bot is NOT folded into "Paused 1".
      await expect(botRowA).toBeVisible();
      await expect(sidebarA.locator('[data-slot="bots-paused-toggle"]')).toHaveCount(0);

      // Navigate away -> paused Bot with nothing pending folds into "Paused 1".
      await sidebarA.locator('[data-slot="space-row"]').filter({ hasText: "sigo" }).click();
      const pausedToggle = sidebarA.locator('[data-slot="bots-paused-toggle"]');
      await expect(pausedToggle).toBeVisible({ timeout: 10_000 });
      await expect(pausedToggle).toContainText("Paused 1");
      await expect(botRowA).toBeHidden();

      // Expand "Paused 1" and click Bot to reopen it -> immediately leaves the fold.
      await pausedToggle.click();
      await expect(botRowA).toBeVisible();
      await botRowA.click();
      await expect(pageA).toHaveURL(new RegExp(`/bots/${botId}$`));
      await expect(sidebarA.locator('[data-slot="bots-paused-toggle"]')).toHaveCount(0);

      // 8. Hide Bots section from sidebar via context menu, then restore via Cmd+K.
      await sidebarA.getByText("Bots", { exact: true }).click({ button: "right" });
      await pageA.getByRole("menuitem", { name: "Hide from sidebar" }).click();
      await expect(sidebarA.getByText("Bots", { exact: true })).toHaveCount(0);

      palette = await openPalette(pageA);
      await palette.getByRole("combobox").fill("Show Bots");
      await palette.getByRole("option", { name: /Show Bots in sidebar/ }).click();
      await expect(sidebarA.getByText("Bots", { exact: true })).toBeVisible();

      // 9. Delete Bot via confirmation dialog -> removes Bot from sidebar, redirects to workbench, and deletes files on disk.
      await expect(homePanel).toBeVisible();
      await homePanel.getByRole("button", { name: "Bot settings" }).click();
      await homePanel.getByRole("button", { name: /^More actions for / }).click();
      await pageA.locator('[data-slot="bot-delete-button"]').click();
      const confirmDialog = pageA.getByRole("alertdialog");
      await expect(confirmDialog).toBeVisible();
      await confirmDialog.getByRole("button", { name: "Delete Bot" }).click();

      await expect(pageA).not.toHaveURL(/\/bots\//, { timeout: 15_000 });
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

test.describe("Bot Materials import (SIGO-644)", () => {
  test.skip(!hc, "Requires SIGO_TEST_HC pointing to an isolated herdr-core binary");
  test.setTimeout(90_000);

  test("imports SOUL.md and MEMORY.md in Bot Materials and rejects AGENTS.md", async ({ page }) => {
    const root = mkdtempSync("/tmp/sigo-bot-materials-import-");
    const socket = join(root, "core.sock");
    const core = isolatedCore(root, socket);
    let localEnv: LocalEnvironment | undefined;

    try {
      const terminals = core.start();
      await writeSpaces(socket, [space("sp-work", "sigo", terminals.shell)]);

      localEnv = await startLocalEnvironment({ root, coreSocket: socket });
      await localEnv.signIn(page);
      await page.goto(localEnv.href, { waitUntil: "domcontentloaded" });

      const owner = await localEnv.owner();
      const createRes = await owner("/api/bots/create", {
        name: "Materials Bot",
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

      // Open Bot home panel (Materials tab is selected by default when there are no tasks).
      await page.locator('[data-slot="bot-header-capsule"]').click();
      const homePanel = page.locator('[data-slot="bot-home-panel"]');
      await expect(homePanel).toBeVisible();
      await expect(homePanel.getByRole("tab", { name: "Materials" })).toHaveAttribute(
        "aria-selected",
        "true",
      );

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
      writeFileSync(agentsFile, "# Repo Agents\nDo not import into Bot Materials.\n", "utf8");

      // Import SOUL.md (lowercase) and MEMORY.md together via Materials.
      await expect(homePanel.locator('[data-slot="bot-materials-import-button"]')).toBeVisible();
      await homePanel
        .locator('[data-slot="bot-materials-import-input"]')
        .setInputFiles([soulFile, memoryFile]);

      await expect(page.getByText("Imported 2 files")).toBeVisible({ timeout: 10_000 });

      // Both files are persisted on disk through the existing save path.
      await expect
        .poll(() => readFileSync(join(botDir, "SOUL.md"), "utf8"))
        .toContain("Always keep pull requests focused and tested.");
      await expect
        .poll(() => readFileSync(join(botDir, "MEMORY.md"), "utf8"))
        .toContain("Prefer pnpm over npm.");

      // Imported content is immediately visible and editable in Materials.
      await homePanel.locator('[data-slot="bot-material-row"][data-doc-kind="soul"]').click();
      const editor = homePanel.locator('[data-slot="bot-document-editor"]');
      await expect(editor).toHaveValue(soulContent);
      const editedSoul = `${soulContent}- Verified editable after import.\n`;
      await editor.fill(editedSoul);
      await homePanel.getByRole("button", { name: "Save" }).click();
      await expect(
        homePanel.locator('[data-slot="bot-material-row"][data-doc-kind="soul"]'),
      ).toBeVisible();
      await expect
        .poll(() => readFileSync(join(botDir, "SOUL.md"), "utf8"))
        .toContain("Verified editable after import.");

      await homePanel.locator('[data-slot="bot-material-row"][data-doc-kind="memory"]').click();
      await expect(homePanel.locator('[data-slot="bot-document-editor"]')).toHaveValue(
        memoryContent,
      );
      await homePanel.getByRole("button", { name: "Back to Materials" }).click();

      // Importing AGENTS.md is rejected with a user-visible toast and leaves disk files untouched.
      await homePanel.locator('[data-slot="bot-materials-import-input"]').setInputFiles(agentsFile);
      await expect(
        page.getByText("Rejected AGENTS.md. Only SOUL.md and MEMORY.md can be imported."),
      ).toBeVisible({ timeout: 10_000 });
      expect(existsSync(join(botDir, "AGENTS.md"))).toBe(false);
      expect(readFileSync(join(botDir, "SOUL.md"), "utf8")).toBe(editedSoul);
      expect(readFileSync(join(botDir, "MEMORY.md"), "utf8")).toBe(memoryContent);

      // Reload confirms imported Materials and Bot home open state persist cleanly.
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(homePanel).toBeVisible();
      await homePanel.locator('[data-slot="bot-material-row"][data-doc-kind="memory"]').click();
      await expect(homePanel.locator('[data-slot="bot-document-editor"]')).toHaveValue(
        memoryContent,
      );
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
