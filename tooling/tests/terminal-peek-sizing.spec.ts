import { join } from "node:path";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { CoreRpcSession } from "#test-fixtures/hc-rpc";

import { localPresizes, localTakes, startLocalEnvironment } from "./local-environment.ts";
import {
  capture,
  expectCornerMarkers,
  expectedPeekGrid,
  openObserving,
  peekFixture,
  requireDesktopPeek,
  setVisibility,
} from "./terminal-peek-fixture.ts";

const hc = process.env.SIGO_TEST_HC;
test.skip(!hc, "Requires an isolated real hc");
test.use({
  colorScheme: "dark",
  viewport: { width: 1440, height: 900 },
});

async function verifyInitialPeekGrid(browserPage?: Page, relayBrowser?: Browser) {
  test.setTimeout(60_000);
  await peekFixture(
    browserPage,
    "fullscreen",
    async ({ page, probe, helper, peek, socketPath }) => {
      const session = await CoreRpcSession.connect(socketPath, { requireFramed: true });
      const supported = session.sizeControl;
      session.close();
      test.skip(!supported, "Requires a core with size control");

      const before = await probe();
      await page.evaluate(() => {
        const observer = new MutationObserver(() => {
          const notice = document.querySelector(
            '.terminal-peek:not([inert]) .terminal-peek-observing[data-observing] [role="status"] + span',
          );
          if (!notice?.textContent) return;
          observer.disconnect();
          document.documentElement.dataset.firstPeekGrid = notice.textContent;
        });
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      });
      await openObserving(helper, peek);
      await expect.poll(async () => (await probe()).grid[1]).toBeLessThan(80);
      const sized = await probe();
      expect(sized.grid[0]).toBeGreaterThan(60);
      expect(sized.keys).toBe(before.keys);
      expect(sized.winches).toBe((before.winches ?? 0) + 1);
      const viewport = peek.getByRole("region", { name: "Terminal screen" });
      const surface = viewport.locator("[data-terminal-view] > div:first-child");
      await expect
        .poll(() =>
          surface.evaluate(
            (element) => element.getBoundingClientRect().width / element.clientWidth,
          ),
        )
        .toBeCloseTo(1);
      await expect(page.locator("html")).toHaveAttribute(
        "data-first-peek-grid",
        `Size kept at ${sized.grid[0]}×${sized.grid[1]}`,
      );
      expect((await localTakes(page)).filter(({ address }) => address === "t8")).toEqual([]);
      await page.keyboard.press("a");
      await expect
        .poll(probe)
        .toMatchObject({ grid: sized.grid, keys: "61", winches: sized.winches });
    },
    { native: !browserPage, freshSize: true, ...(relayBrowser && { relayBrowser }) },
  );
}

test("sets the first Peek grid without taking input over loopback", async ({ page }) => {
  await verifyInitialPeekGrid(page);
});

test("sets the first Peek grid without taking input over relay", async ({ page, browser }) => {
  await verifyInitialPeekGrid(page, browser);
});

test("sets the first Peek grid without taking input in Electron @desktop", async () => {
  requireDesktopPeek();
  await verifyInitialPeekGrid();
});

test("preserves another core viewer's grid when opening a Peek", async ({ page }) => {
  await peekFixture(
    page,
    "fullscreen",
    async ({ helper, peek, probe, socketPath }) => {
      const session = await CoreRpcSession.connect(socketPath, { requireFramed: true });
      try {
        test.skip(!session.sizeControl, "Requires a core with size control");
        const viewer = await session.attachTerminal({
          address: "t8",
          cols: 92,
          rows: 30,
          observe: false,
          resizeNotifications: false,
        });
        await viewer.nextFrame();
        await expect.poll(async () => (await probe()).grid).toEqual([92, 30]);
        const before = await probe();
        await openObserving(helper, peek);
        await expect(peek.getByText("Size kept at 92×30")).toBeVisible();
        expect(await probe()).toEqual(before);
      } finally {
        session.close();
      }
    },
    { freshSize: true },
  );
});

test("simultaneous first Peek views settle on one PTY grid", async ({ page }) => {
  test.setTimeout(60_000);
  await peekFixture(
    page,
    "fullscreen",
    async ({ root, probe, helper, peek, socketPath }) => {
      const session = await CoreRpcSession.connect(socketPath, { requireFramed: true });
      const supported = session.sizeControl;
      session.close();
      test.skip(!supported, "Requires a core with size control");

      const secondEnvironment = await startLocalEnvironment({
        root: join(root, "second-viewer"),
        coreSocket: socketPath,
      });
      const second = await page.context().newPage();
      try {
        await second.setViewportSize({ width: 1080, height: 720 });
        await secondEnvironment.signIn(second);
        await second.goto(secondEnvironment.href);
        const secondHelper = second
          .getByRole("group", { name: "Helpers for peek-parent" })
          .getByRole("link", { name: "peek-helper" });
        const secondPeek = second.getByRole("dialog", { name: "peek-helper peek" });
        await expect(secondHelper).toBeVisible();
        const before = await probe();
        await Promise.all([helper.click(), secondHelper.click()]);
        await expect.poll(async () => (await probe()).grid[1]).toBeLessThan(80);
        const sized = await probe();
        const gridLabel = `Size kept at ${sized.grid[0]}×${sized.grid[1]}`;
        await expect(peek.getByText(gridLabel)).toBeVisible();
        await expect(secondPeek.getByText(gridLabel)).toBeVisible();
        expect(await probe()).toEqual({
          ...sized,
          keys: before.keys,
          winches: (before.winches ?? 0) + 1,
        });
      } finally {
        await second.close();
        await secondEnvironment.dispose();
      }
    },
    { freshSize: true },
  );
});

for (const mode of ["fullscreen", "grid"] as const) {
  test(`a first screen click takes control (${mode})`, async ({ page }) => {
    await peekFixture(page, mode, async ({ probe, helper, peek }) => {
      const before = await probe();
      await openObserving(helper, peek);
      await peek.getByRole("button", { name: "Fit view" }).click();
      await expectCornerMarkers(page, peek, before.grid);
      const grid = await expectedPeekGrid(peek, before.grid);
      const screen = peek.locator("canvas[data-surface-pane]");
      const box = await screen.boundingBox();
      if (!box) throw new Error("Peek screen did not paint");
      const x = box.x + (2.5 * box.width) / before.grid[0];
      const y = box.y + (3.5 * box.height) / before.grid[1];
      await page.mouse.move(x, y);
      expect(await probe()).toEqual(before);
      await page.mouse.click(x, y);
      await expect(peek.getByText("You took control")).toBeVisible();
      const keys =
        mode === "fullscreen" ? Buffer.from("\x1b[<0;3;4M\x1b[<0;3;4m").toString("hex") : "";
      await expect.poll(() => probe()).toMatchObject({ pid: before.pid, keys, grid });
    });
  });
}

test("focus, foregrounding, and resize leave an Observing Peek passive", async ({
  page,
  context,
}, testInfo) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await peekFixture(page, "fullscreen", async ({ probe, helper, peek }) => {
    const before = await probe();
    await openObserving(helper, peek);
    const helperAddress = (await helper.getAttribute("href"))?.split("/").at(-1);
    expect(helperAddress).toMatch(/^t/);
    const devtools = await context.newCDPSession(page);
    await devtools.send("Emulation.setFocusEmulationEnabled", { enabled: false });
    const [other] = await Promise.all([
      page.waitForEvent("popup"),
      page.evaluate(() => {
        window.open("about:blank", "_blank");
      }),
    ]);
    try {
      await other.bringToFront();
      await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(false);
      await page.bringToFront();
      await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
      expect(await probe()).toEqual(before);
      // Headless Chromium exposes real focus but keeps background tabs visible.
      // Exercise the visibility event with the corresponding document state.
      await setVisibility(page, "hidden");
      await setVisibility(page, "visible");
    } finally {
      await other.close();
    }
    await page.setViewportSize({ width: 880, height: 900 });
    try {
      const surface = peek.locator("[data-terminal-view] > div:first-child");
      await expect
        .poll(() =>
          surface.evaluate(
            (element) => element.getBoundingClientRect().width / element.clientWidth,
          ),
        )
        .toBeCloseTo(1);
    } finally {
      await capture(page, testInfo, "observing-narrow");
    }
    expect((await localTakes(page)).filter(({ address }) => address === helperAddress)).toEqual([]);
    expect((await localPresizes(page)).filter(({ address }) => address === helperAddress)).toEqual(
      [],
    );
    await expect(peek.getByText("Observing · type to take control")).toBeVisible();
    expect(await probe()).toEqual(before);
  });
});
