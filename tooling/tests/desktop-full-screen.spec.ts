import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { cleanUp, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";

test("macOS full screen aligns the sidebar toggle with Search @desktop", async () => {
  test.setTimeout(150_000);
  test.skip(
    process.platform !== "darwin" ||
      !process.env.SIGO_TEST_HC ||
      process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires a macOS graphical session and an isolated core.",
  );
  const temp = mkdtempSync("/tmp/sidebar-full-screen-");
  const root = join(temp, "core");
  const socket = join(root, "herdr-core", "default.sock");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(root, "sidebar-full-screen", socket);
    await seedSinglePaneSpace(socket);
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: socket } });
    const page = await app.firstWindow();
    const toggle = page.locator("[data-sidebar-toggle]");
    const searchIcon = page
      .getByRole("button", { name: "Jump to terminal or Space" })
      .locator("svg");
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("title", /^Hide sidebar/);
    const windowed = await toggle.boundingBox();
    expect(windowed).toMatchObject({ x: 84, width: 32, height: 32 });

    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setFullScreen(true),
    );
    await expect(page.locator("html")).toHaveAttribute("data-window-full-screen", "");
    const fullScreen = (await toggle.boundingBox())!;
    const search = (await searchIcon.boundingBox())!;
    expect(
      Math.abs(fullScreen.x + fullScreen.width / 2 - (search.x + search.width / 2)),
    ).toBeLessThan(1);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(await toggle.boundingBox()).toEqual(fullScreen);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(await toggle.boundingBox()).toEqual(fullScreen);

    await page.reload();
    await expect.poll(async () => (await toggle.boundingBox())?.x).toBe(fullScreen.x);
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setFullScreen(false),
    );
    await expect.poll(async () => (await toggle.boundingBox())?.x).toBe(windowed?.x);
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(temp, { recursive: true, force: true }),
    );
  }
});
