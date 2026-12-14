import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { cleanUp, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import { readCoreScreen } from "./scratch-terminal-fixture.ts";

test("macOS Command+V pastes once into Scratch while the layout pane stays selected @desktop", async () => {
  test.skip(
    !process.env.SIGO_TEST_HC ||
      process.env.SIGO_TEST_DESKTOP !== "1" ||
      process.platform !== "darwin",
    "Requires macOS Electron and an isolated real core.",
  );
  test.setTimeout(60_000);
  const root = mkdtempSync("/tmp/sigo-scratch-paste-");
  const socket = join(root, "core", "herdr-core", "default.sock");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(join(root, "core"), "scratch-paste-layout", socket, { probeCwd: root });
    await seedSinglePaneSpace(socket);
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: socket } });
    await app.evaluate(({ app, BrowserWindow, clipboard }) => {
      app.focus({ steal: true });
      BrowserWindow.getAllWindows()[0]?.focus();
      Object.defineProperty(clipboard, "read", { value: async () => [] });
      Object.defineProperty(clipboard, "readText", {
        value: async () => {
          if (!Reflect.get(globalThis, "holdScratchPaste")) return "scratch_paste_witness";
          return new Promise<string>((resolve) =>
            Reflect.set(globalThis, "finishScratchPaste", resolve),
          );
        },
      });
    });

    const page = await app.firstWindow();
    const main = page.getByRole("region", { name: "Terminal screen" });
    await main.click();
    const before = await core.probe();
    await page.getByRole("button", { name: "Scratch", exact: true }).click();
    const sheet = page.locator("[data-scratch-sheet]");
    const input = sheet.getByRole("textbox", { name: "Terminal input" });
    await expect(input).toBeFocused();
    const address = await sheet.getAttribute("data-scratch-address");
    if (!address) throw new Error("Scratch has no terminal address");
    const screen = () => readCoreScreen(socket, address);
    await nativeKey(app, "X");
    await expect.poll(screen).toMatch(/x\s*$/u);

    await nativeKey(app, "V", ["meta"]);
    await expect.poll(screen).toMatch(/xscratch_paste_witness\s*$/u);
    await nativeKey(app, "Y");
    await expect.poll(screen).toMatch(/xscratch_paste_witnessy\s*$/u);

    const menuEnabled = () =>
      app!.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("paste")?.enabled);
    const header = sheet.getByRole("button", { name: "Zoom Scratch" });
    await header.focus();
    await expect.poll(menuEnabled).toBe(false);
    await nativeKey(app, "V", ["meta"]);
    await input.focus();
    await expect.poll(menuEnabled).toBe(true);
    await app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("paste")?.click());
    await expect.poll(screen).toMatch(/xscratch_paste_witnessyscratch_paste_witness\s*$/u);

    await app.evaluate(() => Reflect.set(globalThis, "holdScratchPaste", true));
    await nativeKey(app, "V", ["meta"]);
    await expect
      .poll(() => app!.evaluate(() => typeof Reflect.get(globalThis, "finishScratchPaste")))
      .toBe("function");
    await header.focus();
    await input.focus();
    await app.evaluate(() => {
      Reflect.get(globalThis, "finishScratchPaste")("stale_paste");
      Reflect.set(globalThis, "holdScratchPaste", false);
    });
    await nativeKey(app, "Z");
    await expect.poll(screen).toMatch(/xscratch_paste_witnessyscratch_paste_witnessz\s*$/u);

    const palette = page.getByRole("dialog", { name: "Command palette" });
    const paletteInput = palette.getByRole("combobox");
    const searchCommand = palette.getByRole("option", { name: /^Search terminal/u });
    await nativeKey(app, "K", ["meta"]);
    await paletteInput.fill("Search terminal");
    await expect(searchCommand).not.toHaveAttribute("aria-disabled", "true");
    await searchCommand.click();
    const searchInput = sheet.getByRole("searchbox", { name: "Find terminal content" });
    await expect(searchInput).toBeFocused();
    await expect.poll(menuEnabled).toBe(false);
    await nativeKey(app, "Escape");
    await expect(input).toBeFocused();

    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    const sidebarSearch = sidebar.getByRole("button", { name: "Jump to terminal or Space" });
    await sidebarSearch.focus();
    await sidebarSearch.click();
    await paletteInput.fill("Search terminal");
    await expect(searchCommand).toHaveAttribute("aria-disabled", "true");
    await expect(searchInput).toHaveCount(0);
    expect((await core.probe()).keys).toBe(before.keys);

    await nativeKey(app, "Escape");
    await nativeKey(app, "Escape");
    await expect(palette).toBeHidden();
    await page
      .locator('[data-layout-pane="probe-pane"]')
      .getByRole("region", { name: "Terminal screen" })
      .click();
    await nativeKey(app, "V", ["meta"]);
    await expect
      .poll(async () => (await core!.probe()).keys)
      .toBe(before.keys + Buffer.from("scratch_paste_witness").toString("hex"));
    await expect(sheet).toBeVisible();
    expect(await screen()).toMatch(/xscratch_paste_witnessyscratch_paste_witnessz\s*$/u);
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
