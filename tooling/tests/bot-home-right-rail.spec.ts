import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { BotsService } from "../../packages/daemon-protocol/src/index.ts";
import { installApiProbe } from "./api-probe.ts";
import { startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";

// SIGO-816 end-to-end verification of the unified contextual Right rail for Bot home (ADR-0071, Decision 0133):
// - Space (Files) <-> Bot (Bot home) <-> Workspaces (none) mutual exclusion and instant profile snap
// - 44px horizontal centerline alignment across Bot chat header, centered capsule, and pinned anchors
// - Physical spring expand/collapse with zero top-right anchor coordinate drift and focus return
// - Flat 3-mode 44px Bot home header (Home, Settings, Document editor) with hidden identity header outside Home
// - Independent open & width persistence (Files 220-480px default 288px; Bot home 280-480px default 340px)
// - Spatial shortcut Cmd+Option+B / Ctrl+Alt+B vs Apple-only Space toggle-files Meta+Shift+E (Ctrl+Shift+E is split-down on non-Apple Web)
// - Loading skeleton during Bot switch (no collapse flicker) and right-rail hide on Bot failure
// - Full-height right Overlay drawer on medium-narrow (840px) and narrow (<=720px) viewports with scrim & Escape dismiss

const sidebarOf = (page: Page) => page.getByRole("complementary", { name: "Sidebar" });
const isMac = process.platform === "darwin";
const RIGHT_PANEL_SHORTCUT = isMac ? "Meta+Alt+b" : "Control+Alt+b";
// On Web, toggle-files is bound to Meta+Shift+E on Apple and intentionally unbound on non-Apple (where Ctrl+Shift+E is split-down).
const FILES_SHORTCUT = isMac ? "Meta+Shift+e" : "Control+Shift+e";

async function createBot(
  owner: Awaited<ReturnType<LocalEnvironment["owner"]>>,
  name: string,
  seed: number,
): Promise<string> {
  const res = await owner(BOT_API_PATHS.create, {
    name,
    preset: "blank",
    avatar: { seed, tone: seed },
  });
  expect(res.status).toBe(200);
  const parsed = z.object({ bot: z.object({ id: z.string() }) }).parse(await res.json());
  return parsed.bot.id;
}

test.describe("Unified contextual Right rail & Bot home (SIGO-816)", () => {
  test.setTimeout(90_000);

  test("Space <-> Bot <-> Workspaces exclusivity, 44px alignment, zero anchor drift, 3-mode header, independent persistence, and shortcut boundaries", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-bot-right-rail-");
    const core = await startCore(join(root, "core"), "bot-right-rail");
    let localEnv: LocalEnvironment | undefined;

    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      await localEnv.signIn(page);
      const owner = await localEnv.owner();
      const irisId = await createBot(owner, "Iris", 1);
      const novaId = await createBot(owner, "Nova", 2);

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.goto(localEnv.href, { waitUntil: "domcontentloaded" });

      const shell = page.locator(".workbench-shell");
      const sidebar = sidebarOf(page);
      const rightToggle = page.locator(".workbench-anchor-right [data-right-rail-toggle]");
      const railHost = page.locator('[data-slot="right-rail-host"]');
      const homePanel = page.locator('[data-slot="bot-home-panel"]');

      // 1. On Space: open Files rail and resize to a custom width (288 + 48 = 336px).
      await expect(shell).toHaveAttribute("data-right-rail-profile", "files");
      await expect(rightToggle).toHaveAttribute("aria-label", "Show files");
      await rightToggle.click();
      await expect(shell).toHaveAttribute("data-right-rail", "open");
      await expect(shell).toHaveAttribute("data-right-rail-phase", "expanded");

      const resizeHandle = page.locator('[data-slot="right-rail-resize-handle"]');
      await resizeHandle.focus();
      await page.keyboard.press("Shift+ArrowLeft");
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem("sigo:files-rail-width")))
        .toBe("336");

      // 2. Switch from Space (with Files open) to Bot Iris: instant snap to bot-home (closed), single anchor, no dual rail.
      const irisRow = sidebar.locator(`[data-slot="bot-row"][data-bot-id="${irisId}"]`);
      await expect(irisRow).toBeVisible({ timeout: 20_000 });
      await irisRow.click();
      await expect(page).toHaveURL(new RegExp(`/bots/${irisId}$`));

      await expect(shell).toHaveAttribute("data-right-rail-profile", "bot-home");
      await expect(shell).toHaveAttribute("data-right-rail", "closed");
      await expect(shell).toHaveAttribute("data-right-rail-phase", "collapsed");
      await expect(page.locator("[data-right-rail-toggle]")).toHaveCount(1);
      await expect(rightToggle).toHaveAttribute("aria-label", "Show Bot home");
      await expect(page.locator('[data-slot="files-rail"]')).toBeHidden();
      // Lazy first mount: Bot home is not mounted before first open.
      await expect(homePanel).toHaveCount(0);

      // 3. Verify 44px horizontal centerline alignment (y = 22px) & absence of local header toggle button.
      await expect(page.getByRole("button", { name: "Home", exact: true })).toHaveCount(0);
      const geometry = await page.evaluate(() => {
        const header = document
          .querySelector('[data-slot="bot-chat-header"]')!
          .getBoundingClientRect();
        const capsule = document
          .querySelector('[data-slot="bot-header-capsule"]')!
          .getBoundingClientRect();
        const leftAnchor = document
          .querySelector('[data-slot="shell-left-anchor"]')!
          .getBoundingClientRect();
        const rightAnchor = document
          .querySelector('[data-slot="shell-right-anchor"]')!
          .getBoundingClientRect();
        return {
          headerTop: Math.round(header.top),
          headerHeight: Math.round(header.height),
          capsuleCenterY: Math.round(capsule.top + capsule.height / 2),
          leftCenterY: Math.round(leftAnchor.top + leftAnchor.height / 2),
          rightCenterY: Math.round(rightAnchor.top + rightAnchor.height / 2),
        };
      });
      expect(geometry.headerTop).toBe(0);
      expect(geometry.headerHeight).toBe(44);
      expect(Math.abs(geometry.capsuleCenterY - 22)).toBeLessThanOrEqual(1);
      expect(geometry.leftCenterY).toBe(22);
      expect(geometry.rightCenterY).toBe(22);

      // 4. Open Bot home via pinned top-right anchor: spring open, zero coordinate drift, flat surface inside right-rail host.
      const anchorBefore = await rightToggle.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { right: Math.round(r.right), top: Math.round(r.top) };
      });
      await rightToggle.click();
      await expect(shell).toHaveAttribute("data-right-rail", "open");
      await expect(shell).toHaveAttribute("data-right-rail-phase", "expanded");
      await expect(homePanel).toBeVisible();
      await expect(railHost.locator('[data-slot="bot-home-panel"]')).toHaveCount(1);
      await expect(homePanel.getByRole("button", { name: "Collapse home" })).toHaveCount(0);

      const anchorAfter = await rightToggle.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { right: Math.round(r.right), top: Math.round(r.top) };
      });
      expect(anchorAfter).toEqual(anchorBefore);

      // Bot home 44px header aligns to y = 22px and starts at default width 340px.
      const railHeaderBox = await homePanel
        .locator('[data-slot="bot-home-header"]')
        .evaluate((el) => {
          const r = el.getBoundingClientRect();
          return { top: Math.round(r.top), height: Math.round(r.height) };
        });
      expect(railHeaderBox).toEqual({ top: 0, height: 44 });
      await expect
        .poll(() =>
          page
            .locator('[data-slot="right-rail-track"]')
            .evaluate((el) => Math.round(el.getBoundingClientRect().width)),
        )
        .toBe(340);

      // 5. Verify 3-mode 44px Bot home header (Home -> Settings -> Home -> SOUL.md editor -> Home).
      await expect(homePanel.locator('[data-slot="bot-home-identity"]')).toBeVisible();
      await homePanel.getByRole("button", { name: "Bot settings" }).click();
      await expect(homePanel.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
      await expect(homePanel.locator('[data-slot="bot-home-identity"]')).toHaveCount(0);
      await homePanel.getByRole("button", { name: "Back to Home" }).click();
      await expect(homePanel.getByRole("tablist", { name: "Home", exact: true })).toBeVisible();
      await expect(homePanel.locator('[data-slot="bot-home-identity"]')).toBeVisible();

      await homePanel.locator('[data-slot="bot-material-row"][data-doc-kind="soul"]').click();
      await expect(homePanel.getByRole("heading", { name: "SOUL.md" })).toBeVisible();
      await expect(homePanel.getByRole("button", { name: "Save" })).toBeVisible();
      await expect(homePanel.locator('[data-slot="bot-home-identity"]')).toHaveCount(0);
      await homePanel.getByRole("button", { name: "Back to Materials" }).click();
      await expect(homePanel.locator('[data-slot="bot-home-identity"]')).toBeVisible();

      // 6. Resize Bot home via keyboard (340 + 48 = 388px) -> persists independently from Files (336px) across Bots and reload.
      await resizeHandle.focus();
      await page.keyboard.press("Shift+ArrowLeft");
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem("sigo:bot-home-rail-width")))
        .toBe("388");
      expect(await page.evaluate(() => localStorage.getItem("sigo:files-rail-width"))).toBe("336");

      const novaRow = sidebar.locator(`[data-slot="bot-row"][data-bot-id="${novaId}"]`);
      await novaRow.click();
      await expect(page).toHaveURL(new RegExp(`/bots/${novaId}$`));
      await expect(homePanel).toBeVisible();
      await expect(homePanel).toHaveAttribute("aria-label", "Nova home");
      await expect
        .poll(() =>
          page
            .locator('[data-slot="right-rail-track"]')
            .evaluate((el) => Math.round(el.getBoundingClientRect().width)),
        )
        .toBe(388);

      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(homePanel).toBeVisible();
      await expect
        .poll(() =>
          page
            .locator('[data-slot="right-rail-track"]')
            .evaluate((el) => Math.round(el.getBoundingClientRect().width)),
        )
        .toBe(388);

      // 7. Shortcut boundaries on Bot view: Cmd+Shift+E is disabled (no-op), Cmd+Option+B toggles Bot home!
      await page.locator('[data-slot="bot-chat-header"]').click({ position: { x: 8, y: 8 } });
      await page.keyboard.press(FILES_SHORTCUT);
      await expect(shell).toHaveAttribute("data-right-rail", "open");
      await expect(shell).toHaveAttribute("data-right-rail-profile", "bot-home");

      await page.keyboard.press(RIGHT_PANEL_SHORTCUT);
      await expect(shell).toHaveAttribute("data-right-rail", "closed");
      await expect(shell).toHaveAttribute("data-right-rail-phase", "collapsed");

      await page.keyboard.press(RIGHT_PANEL_SHORTCUT);
      await expect(shell).toHaveAttribute("data-right-rail", "open");
      await expect(shell).toHaveAttribute("data-right-rail-phase", "expanded");

      // 8. Focus rescue on collapse + capsule toggle + View guardrails opening straight into Settings.
      await homePanel.getByRole("tab", { name: "Tasks" }).focus();
      await page.keyboard.press(RIGHT_PANEL_SHORTCUT);
      await expect(shell).toHaveAttribute("data-right-rail", "closed");
      await expect(rightToggle).toBeFocused();

      // Clicking centered Bot capsule toggles Bot home open and closed.
      await page.locator('[data-slot="bot-header-capsule"]').click();
      await expect(shell).toHaveAttribute("data-right-rail", "open");
      await page.locator('[data-slot="bot-header-capsule"]').click();
      await expect(shell).toHaveAttribute("data-right-rail", "closed");

      // Clicking View on first-turn guardrails opens right rail directly into Settings mode.
      await page.locator('[data-slot="bot-guardrails-view-button"]').click();
      await expect(shell).toHaveAttribute("data-right-rail", "open");
      await expect(homePanel.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
      await expect(homePanel.locator('[data-slot="bot-home-identity"]')).toHaveCount(0);

      // 9. Return to Space -> snaps back to Files open at its independent 336px width; Cmd+Shift+E closes Files.
      await sidebar.getByText("bot-right-rail").click();
      await expect(shell).toHaveAttribute("data-right-rail-profile", "files");
      await expect(shell).toHaveAttribute("data-right-rail", "open");
      await expect(shell).toHaveAttribute("data-right-rail-phase", "expanded");
      await expect
        .poll(() =>
          page
            .locator('[data-slot="right-rail-track"]')
            .evaluate((el) => Math.round(el.getBoundingClientRect().width)),
        )
        .toBe(336);

      // 10. Workspaces overlay hides right rail + anchor without overwriting Files open preference (and shortcuts do not misfire).
      await page.goto(`${localEnv.href}?workspaces=all`, { waitUntil: "domcontentloaded" });
      await expect(shell).toHaveAttribute("data-right-rail-profile", "none");
      await expect(shell).not.toHaveAttribute("data-right-rail");
      await expect(page.locator("[data-right-rail-toggle]")).toHaveCount(0);
      await page.keyboard.press(FILES_SHORTCUT);
      await expect(shell).toHaveAttribute("data-right-rail-profile", "none");
      expect(await page.evaluate(() => localStorage.getItem("sigo:files-rail-open"))).toBe("true");

      // Returning to Space restores Files open; toggle-files Meta+Shift+E closes it on Apple Web (non-Apple Web uses Ctrl+Alt+B).
      await page.goto(localEnv.href, { waitUntil: "domcontentloaded" });
      await expect(shell).toHaveAttribute("data-right-rail-profile", "files");
      await expect(shell).toHaveAttribute("data-right-rail", "open");
      await page.locator(".workbench-tabs").click({ position: { x: 8, y: 8 } });
      if (isMac) {
        await page.keyboard.press(FILES_SHORTCUT);
      } else {
        await page.keyboard.press(RIGHT_PANEL_SHORTCUT);
      }
      await expect(shell).toHaveAttribute("data-right-rail", "closed");
    } finally {
      await localEnv?.dispose();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("Bot home shows loading skeleton during slow Bot switch, hides right rail on Bot failure, and uses full-height overlay drawer on medium-narrow and <=720px viewports", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-bot-right-rail-edge-");
    const core = await startCore(join(root, "core"), "bot-right-rail-edge");
    let localEnv: LocalEnvironment | undefined;

    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      await localEnv.signIn(page);
      const owner = await localEnv.owner();
      const irisId = await createBot(owner, "Iris", 1);
      const novaId = await createBot(owner, "Nova", 2);

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ reducedMotion: "no-preference" });
      const apiProbe = await installApiProbe(page);
      await page.goto(`${localEnv.href}/bots/${irisId}`, { waitUntil: "domcontentloaded" });

      const shell = page.locator(".workbench-shell");
      const sidebar = sidebarOf(page);
      const track = page.locator('[data-slot="right-rail-track"]');
      const scrim = page.locator('[data-slot="right-rail-scrim"]');
      const resizeHandle = page.locator('[data-slot="right-rail-resize-handle"]');
      const rightToggle = page.locator(".workbench-anchor-right [data-right-rail-toggle]");
      const homePanel = page.locator('[data-slot="bot-home-panel"]');

      // Open Bot home on Iris.
      await rightToggle.click();
      await expect(homePanel).toBeVisible();

      // Hold Nova's Secure channel conversation fetch and stream to observe the flat right-rail loading skeleton (zero collapse flicker), then delete Nova so releasing returns a real 404.
      await apiProbe.hold(BotsService.method.getBot.path, novaId);
      await apiProbe.hold(BotsService.method.streamBots.path, novaId);

      await sidebar.locator(`[data-slot="bot-row"][data-bot-id="${novaId}"]`).click();
      await expect(page).toHaveURL(new RegExp(`/bots/${novaId}$`));
      await expect(shell).toHaveAttribute("data-right-rail", "open");
      await expect(page.locator('[data-slot="bot-home-skeleton"]')).toBeVisible();
      // Wait for both the detail query and the live stream to be held before releasing them together.
      await expect.poll(() => apiProbe.held()).toBe(2);

      // Delete Nova on the host daemon and release the held Secure channel request -> real 404 drops right rail to "none", hides anchor, preserves saved bot-home open state.
      const deleted = await owner(BOT_API_PATHS.delete, { botId: novaId });
      expect(deleted.ok).toBe(true);
      await apiProbe.release();
      await expect(page.getByRole("heading", { name: "Bot is no longer available" })).toBeVisible({
        timeout: 15_000,
      });
      await expect(shell).toHaveAttribute("data-right-rail-profile", "none");
      await expect(shell).not.toHaveAttribute("data-right-rail");
      await expect(page.locator("[data-right-rail-toggle]")).toHaveCount(0);
      expect(await page.evaluate(() => localStorage.getItem("sigo:bot-home-rail-open"))).toBe(
        "true",
      );

      // Return to healthy Iris -> Bot home restores open automatically.
      await sidebar.locator(`[data-slot="bot-row"][data-bot-id="${irisId}"]`).click();
      await expect(shell).toHaveAttribute("data-right-rail-profile", "bot-home");
      await expect(shell).toHaveAttribute("data-right-rail", "open");
      await expect(homePanel).toBeVisible();

      // Medium-narrow desktop (840x900): Bot home renders as full-height right Overlay with scrim, Escape dismiss, and focus return.
      await page.setViewportSize({ width: 840, height: 900 });
      await expect(shell).toHaveAttribute("data-right-rail-overlay", "true");
      await expect(scrim).toBeVisible();
      await expect(resizeHandle).toBeVisible();

      const mediumBox = await track.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return {
          top: Math.round(r.top),
          bottom: Math.round(r.bottom),
          right: Math.round(r.right),
          width: Math.round(r.width),
        };
      });
      expect(mediumBox).toEqual({ top: 0, bottom: 900, right: 840, width: 340 });

      await page.setViewportSize({ width: 840, height: 420 });
      await homePanel.getByRole("button", { name: "Bot settings" }).click();
      await homePanel.locator('[data-slot="bot-home-scroll"]').hover();
      const thumb = homePanel.locator('[data-slot="rail-scrollbar-thumb"]');
      await expect(thumb).toBeVisible();
      const thumbBox = (await thumb.boundingBox())!;
      expect(thumbBox.x + thumbBox.width).toBeCloseTo(mediumBox.right);
      await page.setViewportSize({ width: 840, height: 900 });

      await scrim.click({ position: { x: 20, y: 450 } });
      await expect(shell).toHaveAttribute("data-right-rail", "closed");
      await expect(rightToggle).toBeFocused();

      await rightToggle.click();
      await expect(shell).toHaveAttribute("data-right-rail-phase", "expanded");
      await page.keyboard.press("Escape");
      await expect(shell).toHaveAttribute("data-right-rail", "closed");
      await expect(rightToggle).toBeFocused();

      // Narrow viewport (<=720px, 390x844): full-height right Overlay drawer with clamped width, no resize handle, scrim & Escape close.
      await page.setViewportSize({ width: 390, height: 844 });
      await rightToggle.click();
      await expect(shell).toHaveAttribute("data-right-rail", "open");
      await expect(shell).toHaveAttribute("data-right-rail-overlay", "true");
      await expect(shell).toHaveAttribute("data-right-rail-phase", "expanded");
      await expect(scrim).toBeVisible();
      await expect(resizeHandle).toHaveCount(0);

      const narrowBox = await track.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return {
          top: Math.round(r.top),
          bottom: Math.round(r.bottom),
          right: Math.round(r.right),
          width: Math.round(r.width),
        };
      });
      expect(narrowBox.top).toBe(0);
      expect(narrowBox.bottom).toBe(844);
      expect(narrowBox.right).toBe(390);
      expect(narrowBox.width).toBeGreaterThanOrEqual(240);
      expect(narrowBox.width).toBeLessThanOrEqual(390 - 48);

      await scrim.click({ position: { x: 20, y: 420 } });
      await expect(shell).toHaveAttribute("data-right-rail", "closed");
      await expect(rightToggle).toBeFocused();
    } finally {
      await localEnv?.dispose();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
