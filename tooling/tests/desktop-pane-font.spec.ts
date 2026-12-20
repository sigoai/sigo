import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  captureScreen,
  cleanUp,
  layoutRpc,
  seedSinglePaneSpace,
  startCore,
} from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey, type Modifier } from "./desktop-keyboard.ts";

async function closeDesktop(app: Awaited<ReturnType<typeof launchDesktop>> | undefined) {
  if (!app) return;
  console.log("清理：关闭本用例的桌面窗口");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await expect.poll(() => app.windows().length).toBe(0);
  console.log("清理：窗口已关闭，按现有策略退出应用");
  await app.close();
  console.log("清理：应用已退出");
}

test("Desktop pane font menu is keyboard accessible and font shortcuts resize only the terminal @desktop", async () => {
  const testInfo = test.info();
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" ||
      !process.env.SIGO_TEST_HC ||
      process.platform !== "darwin",
    "需要 macOS 图形会话、Electron 与真实隔离 core。",
  );
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-font-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(join(root, "core"), "font-probe");
    const { probe, socketPath } = core;
    await seedSinglePaneSpace(socketPath);
    const desktop = await launchDesktop(root, undefined, { env: { HC_SOCKET: socketPath } });
    app = desktop;
    await desktop.context().tracing.start({ screenshots: true, snapshots: true });
    const page = await desktop.firstWindow();
    const viewport = page.getByRole("region", { name: "Terminal screen" });
    const trigger = page.getByRole("button", { name: "Pane menu" });
    const submenu = page.getByRole("menuitem", { name: "Font size", exact: true });
    const terminal = page.getByRole("textbox", { name: "Terminal input" });
    const zoom = () =>
      desktop.evaluate(
        ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.zoomLevel,
      );

    await expect(viewport.locator("canvas")).toBeVisible();
    await viewport.press("Enter");
    await expect(terminal).toBeFocused();
    await page.keyboard.press("a");
    await expect.poll(async () => (await probe()).keys).toBe("61");
    const before = await probe();
    const previousZoom = await zoom();
    const layoutBefore = (await layoutRpc(socketPath, "doc.get")).result;
    expect(layoutBefore?.value).toBeDefined();
    await expect(viewport).toHaveAttribute("data-scene-font-size", "14");

    await test.step("鼠标打开字号子菜单", async () => {
      await trigger.click();
      await submenu.click();
      await expect(page.getByRole("menuitemradio", { name: "14 px", exact: true })).toBeChecked();
      await expect(page.getByRole("menuitemradio", { name: "18 px", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await page.mouse.move(0, 0);
    });

    await test.step("箭头键打开字号子菜单并选定 18 px", async () => {
      await trigger.press("Enter");
      await submenu.focus();
      await page.keyboard.press("ArrowRight");
      await expect(page.getByRole("menuitemradio", { name: "10 px", exact: true })).toBeFocused();
      for (const name of [11, 12, 13, 14, 15, 16, 17, 18]) {
        await page.keyboard.press("ArrowDown");
        await expect(
          page.getByRole("menuitemradio", { name: `${name} px`, exact: true }),
        ).toBeFocused();
      }
      await page.keyboard.press("Enter");
      await expect(viewport).toHaveAttribute("data-scene-font-size", "18");
      await expect.poll(async () => (await probe()).grid[0]).toBeLessThan(before.grid[0]);
      console.log("字号 14 和 18 的真实 PTY", before, await probe());
    });

    await test.step("刷新保持覆盖，原生终端菜单显示主组合和等号别名", async () => {
      await page.reload();
      await expect(viewport).toHaveAttribute("data-scene-font-size", "18");
      await viewport.press("Enter");
      await expect(terminal).toBeFocused();
      await expect
        .poll(() =>
          desktop.evaluate(({ Menu }) => {
            const item = Menu.getApplicationMenu()?.getMenuItemById("font-increase");
            return { label: item?.label, enabled: item?.enabled };
          }),
        )
        .toEqual({ label: expect.stringMatching(/⌘\+.*⌘=/), enabled: true });
    });

    await test.step("终端焦点下等号别名可连发，边界和复原保持整页缩放", async () => {
      await terminal.focus();
      await nativeKey(desktop, "=", ["meta"], 1);
      await expect(viewport).toHaveAttribute("data-scene-font-size", "20");
      expect(await zoom()).toBe(previousZoom);
      await nativeKey(desktop, "=", ["meta"]);
      await expect(viewport).toHaveAttribute("data-scene-font-size", "20");
      expect(await zoom()).toBe(previousZoom);
      await trigger.click();
      await submenu.hover();
      const increase = page.getByRole("menuitem", { name: "Increase terminal font size" });
      await expect(increase).toBeDisabled();
      await expect(page.getByRole("menuitemradio", { name: "20 px", exact: true })).toBeChecked();
      await page.screenshot({ path: testInfo.outputPath("font-boundary-20.png") });
      await page.getByRole("menuitemradio", { name: "10 px", exact: true }).click();
      await expect(viewport).toHaveAttribute("data-scene-font-size", "10");
      await terminal.focus();
      await nativeKey(desktop, "-", ["meta"]);
      await expect(viewport).toHaveAttribute("data-scene-font-size", "10");
      expect(await zoom()).toBe(previousZoom);
      await trigger.click();
      await submenu.hover();
      await expect(
        page.getByRole("menuitem", { name: "Decrease terminal font size" }),
      ).toBeDisabled();
      await page.screenshot({ path: testInfo.outputPath("font-boundary-10.png") });
      await page.keyboard.press("Escape");
      await terminal.focus();
      await nativeKey(desktop, "0", ["meta"]);
      await expect(viewport).toHaveAttribute("data-scene-font-size", "14");
      await expect
        .poll(async () => {
          const reading = await probe();
          return { pid: reading.pid, grid: reading.grid, keys: reading.keys };
        })
        .toEqual({ pid: before.pid, grid: before.grid, keys: before.keys });
      expect((await layoutRpc(socketPath, "doc.get")).result).toEqual(layoutBefore);
      expect(await zoom()).toBe(previousZoom);
    });

    await test.step("终端输入焦点外保留宿主菜单缩放", async () => {
      await trigger.focus();
      await expect(trigger).toBeFocused();
      await nativeKey(desktop, "+", ["meta"]);
      await expect.poll(zoom).toBe((previousZoom ?? 0) + 0.5);
      await expect(viewport).toHaveAttribute("data-scene-font-size", "14");
    });

    await test.step("紧接焦点切换的字号组合按实际 DOM 焦点路由", async () => {
      async function switchAndZoom(keyCode: string, modifiers: Modifier[], zoomKey: string) {
        await desktop.evaluate(
          ({ BrowserWindow }, [key, mods, zoom]) => {
            const contents = BrowserWindow.getAllWindows()[0]!.webContents;
            contents.sendInputEvent({ type: "keyDown", keyCode: key, modifiers: mods });
            contents.sendInputEvent({ type: "keyUp", keyCode: key, modifiers: mods });
            contents.sendInputEvent({ type: "keyDown", keyCode: zoom, modifiers: ["meta"] });
            contents.sendInputEvent({ type: "keyUp", keyCode: zoom, modifiers: ["meta"] });
          },
          [keyCode, modifiers, zoomKey] as const,
        );
      }
      await viewport.focus();
      const outsideZoom = await zoom();
      await switchAndZoom("Enter", [], "=");
      await expect(terminal).toBeFocused();
      await expect(viewport).toHaveAttribute("data-scene-font-size", "15");
      expect(await zoom()).toBe(outsideZoom);

      await switchAndZoom("Escape", ["shift"], "+");
      await expect(viewport).toBeFocused();
      await expect(viewport).toHaveAttribute("data-scene-font-size", "16");
      expect(await zoom()).toBe(outsideZoom);

      await desktop.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0]!;
        window.show();
        window.focus();
        window.webContents.focus();
      });
      await expect
        .poll(() =>
          desktop.evaluate(({ BrowserWindow }) => {
            const window = BrowserWindow.getAllWindows()[0]!;
            return [window.isFocused(), window.webContents.isFocused()];
          }),
        )
        .toEqual([true, true]);
      await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
      await expect(viewport).toBeFocused();
      const zoomFocus = await page.evaluateHandle(() => {
        const observed: { focused: boolean; label: string | null } = {
          focused: false,
          label: null,
        };
        window.addEventListener(
          "keydown",
          (event) => {
            if (!event.metaKey || event.key !== "+") return;
            observed.focused = document.hasFocus();
            observed.label = document.activeElement?.getAttribute("aria-label") ?? null;
          },
          { capture: true },
        );
        return observed;
      });
      await switchAndZoom("Tab", [], "+");
      await expect
        .poll(() => zoomFocus.jsonValue())
        .toEqual({ focused: true, label: "Search current terminal" });
      await expect.poll(zoom).toBe((outsideZoom ?? 0) + 0.5);
      await expect(viewport).toHaveAttribute("data-scene-font-size", "16");
    });

    await test.step("原生视图菜单仍可直接缩放且没有竞争的 accelerator", async () => {
      const menu = await desktop.evaluate(({ Menu }) =>
        ["page-zoom-reset", "page-zoom-in", "page-zoom-out"].map((id) => {
          const item = Menu.getApplicationMenu()?.getMenuItemById(id);
          return [item?.label, item?.accelerator ?? null];
        }),
      );
      expect(menu).toEqual([
        ["Actual Size", null],
        ["Zoom In", null],
        ["Zoom Out", null],
      ]);
      const beforeClick = await zoom();
      await desktop.evaluate(({ Menu }) =>
        Menu.getApplicationMenu()?.getMenuItemById("page-zoom-out")?.click(),
      );
      await expect.poll(zoom).toBe((beforeClick ?? 0) - 0.5);
      await desktop.evaluate(({ Menu }) =>
        Menu.getApplicationMenu()?.getMenuItemById("page-zoom-reset")?.click(),
      );
      await expect.poll(zoom).toBe(0);
      await expect(viewport).toHaveAttribute("data-scene-font-size", "16");
    });
  } finally {
    await cleanUp(
      () => app?.context().tracing.stop({ path: testInfo.outputPath("electron-trace.zip") }),
      () => closeDesktop(app),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("Desktop enhanced keyboard still scrolls locally on primary screen and sends negotiated keys on alt screen @desktop", async () => {
  const testInfo = test.info();
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" ||
      !process.env.SIGO_TEST_HC ||
      process.platform !== "darwin",
    "需要 macOS 图形会话、Electron 与真实隔离 core。",
  );
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-history-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(join(root, "core"), "history-probe", undefined, {
      mode: "history-keys",
    });
    const { probe, socketPath } = core;
    await seedSinglePaneSpace(socketPath);
    const desktop = await launchDesktop(root, undefined, { env: { HC_SOCKET: socketPath } });
    app = desktop;
    await desktop.context().tracing.start({ screenshots: true, snapshots: true });
    const page = await desktop.firstWindow();
    const viewport = page
      .getByRole("region", { name: "history-probe terminal" })
      .getByRole("region", { name: "Terminal screen" });
    const canvas = viewport.locator("canvas");
    const screen = await captureScreen(page);
    const latest = page.getByRole("button", { name: "Jump to latest" });
    const top = () => viewport.evaluate((element) => element.scrollTop);
    const max = () => viewport.evaluate((element) => element.scrollHeight - element.clientHeight);
    const keys = async () => (await probe()).keys;
    const hex = (bytes: string) => Buffer.from(bytes).toString("hex");
    const legacy = "a\x1b[1;9F\x1b[5~\x1b[H\x1b[F";
    const alternate = legacy + "ev\x1b[6;9~";
    const enhanced = alternate + "e\x1b[5;9~\x1b[5;9:2~\x1b[5;9:3~";
    await expect(canvas).toBeVisible();
    await viewport.press("Enter");
    await expect(page.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    await page.keyboard.press("a");
    await expect.poll(keys).toBe("61");
    const before = await probe();
    await expect.poll(top).toBeGreaterThan(0);
    await expect.poll(async () => Math.abs((await top()) - (await max()))).toBeLessThan(1);
    const mainRange = await max();

    await test.step("普通屏翻页重叠一行，顶底动作不发键", async () => {
      await viewport.focus();
      await expect(viewport).toBeFocused();
      const bottom = await top();
      const box = await canvas.boundingBox();
      if (!box) throw new Error("终端画布未显示。");
      const line = box.height / before.grid[1];
      await nativeKey(desktop, "PageUp", ["meta"]);
      await expect(latest).toBeVisible();
      await expect
        .poll(async () => Math.abs(bottom - (await top()) - (before.grid[1] - 1) * line))
        .toBeLessThanOrEqual(2);
      await viewport.screenshot({ path: testInfo.outputPath("history.png") });
      await nativeKey(desktop, "Home", ["meta"]);
      await expect.poll(top).toBe(0);
      await nativeKey(desktop, "End", ["meta"]);
      await expect(latest).toBeHidden();
      await expect.poll(top).toBe(bottom);
      expect(await probe()).toEqual(before);
    });

    await test.step("普通功能键原样发送，主屏增强键盘时滚轮和工作台翻页仍可回看", async () => {
      await viewport.press("Enter");
      await expect(page.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
      await nativeKey(desktop, "End", ["meta"]);
      await page.keyboard.press("PageUp");
      await page.keyboard.press("Home");
      await page.keyboard.press("End");
      await expect.poll(keys).toBe(hex(legacy));
      await page.keyboard.insertText("e");
      await expect.poll(() => screen(canvas)).toContain(`KEYS[${hex(legacy + "e")}]`);
      await nativeKey(desktop, "=", ["meta"]);
      await expect(viewport).toHaveAttribute("data-scene-font-size", "15");
      await nativeKey(desktop, "0", ["meta"]);
      await expect(viewport).toHaveAttribute("data-scene-font-size", "14");
      const expectedLegacy = { pid: before.pid, grid: before.grid, keys: hex(legacy + "e") };
      await expect
        .poll(async () => {
          const reading = await probe();
          return { pid: reading.pid, grid: reading.grid, keys: reading.keys };
        })
        .toEqual(expectedLegacy);
      const box = await canvas.boundingBox();
      if (!box) throw new Error("终端画布未显示。");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -600);
      await expect(latest).toBeVisible();
      {
        const reading = await probe();
        expect({ pid: reading.pid, grid: reading.grid, keys: reading.keys }).toEqual(
          expectedLegacy,
        );
      }
      await viewport.screenshot({ path: testInfo.outputPath("inline-wheel.png") });
      await nativeKey(desktop, "End", ["meta"]);
      await expect(latest).toBeHidden();
      await nativeKey(desktop, "PageUp", ["meta"]);
      await expect(latest).toBeVisible();
      {
        const reading = await probe();
        expect({ pid: reading.pid, grid: reading.grid, keys: reading.keys }).toEqual(
          expectedLegacy,
        );
      }
      await nativeKey(desktop, "End", ["meta"]);
      await expect(latest).toBeHidden();
    });

    await test.step("备用屏保留增强 PageUp 的按下、连发和松开，回主屏后恢复历史", async () => {
      await page.keyboard.insertText("v");
      await expect.poll(max).toBeLessThan(mainRange / 2);
      await nativeKey(desktop, "PageDown", ["meta"]);
      await expect.poll(keys).toBe(hex(alternate));
      await page.keyboard.insertText("e");
      await expect.poll(() => screen(canvas)).toContain(`KEYS[${hex(alternate + "e")}]`);
      await nativeKey(desktop, "PageUp", ["meta"], 1);
      await expect.poll(keys).toBe(hex(enhanced));
      expect(await max()).toBeLessThan(mainRange / 2);
      await page.keyboard.insertText("b");
      await expect.poll(max).toBeGreaterThan(mainRange / 2);
      if ((await max()) - (await top()) >= 1) await nativeKey(desktop, "End", ["meta"]);
      await expect.poll(async () => Math.abs((await top()) - (await max()))).toBeLessThan(1);
      const restoredTop = await top();
      await nativeKey(desktop, "PageUp", ["meta"]);
      await expect.poll(top).toBeLessThan(restoredTop);
      {
        const reading = await probe();
        expect({ pid: reading.pid, grid: reading.grid, keys: reading.keys }).toEqual({
          pid: before.pid,
          grid: before.grid,
          keys: hex(enhanced + "b"),
        });
      }
      console.log("分页前后真实 PTY", before, await probe());
    });

    await test.step("输出区保留显式工作台绑定", async () => {
      const url = new URL(page.url());
      url.searchParams.set("settings", "keyboard");
      await page.goto(url.href);
      const settings = page.getByRole("dialog", { name: "Settings" });
      await settings
        .getByRole("searchbox", { name: "Search shortcuts by name or key" })
        .fill("Settings");
      await settings.getByRole("button", { name: /^Change the Settings shortcut(,|$)/ }).click();
      const editor = settings.getByRole("region", { name: "Edit the Settings shortcut" });
      await editor.getByLabel("Scope").selectOption("workbench");
      // The key click opened the editor recording; choosing a scope keeps the recorder focused.
      await expect(editor.getByRole("button", { name: "Record combination" })).toBeFocused();
      await nativeKey(desktop, "PageUp", ["meta"]);
      await editor.getByRole("button", { name: "Save binding" }).click();
      await expect(editor).toBeHidden();
      await settings.getByRole("button", { name: "Close settings" }).click();
      await expect(settings).toBeHidden();
      await viewport.focus();
      await expect(viewport).toBeFocused();
      await expect.poll(top).toBeGreaterThan(0);
      const beforeShortcut = await top();
      const document = async () => (await layoutRpc(socketPath, "doc.get")).result;
      const original = await document();
      const probeBeforeShortcut = await probe();
      await nativeKey(desktop, "PageUp", ["meta"]);
      await expect
        .poll(async () => ({ settings: await settings.isVisible(), top: await top() }))
        .toEqual({ settings: true, top: beforeShortcut });
      expect(await probe()).toEqual(probeBeforeShortcut);
      expect(await document()).toEqual(original);
      console.log("显式工作台绑定打开设置并保持原画面", {
        top: beforeShortcut,
        ...probeBeforeShortcut,
      });
    });
  } finally {
    await cleanUp(
      () => app?.context().tracing.stop({ path: testInfo.outputPath("electron-trace.zip") }),
      () => closeDesktop(app),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
