import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { cleanUp, evidenceDir, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import { startLocalEnvironment } from "./local-environment.ts";

async function captureDiagnosticEvidence(page: Page, host: "web" | "desktop") {
  const evidence = evidenceDir("SIGO-244");
  const settings = page.getByRole("dialog", { name: "Settings" });
  const area = settings.getByRole("button", { name: "Test area" });
  const diagnostic = settings.getByRole("region", { name: "Shortcut diagnostics" });
  await page.setViewportSize({ width: 720, height: 680 });
  const axeSource = readFileSync(
    createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
    "utf8",
  );
  await page.evaluate(axeSource);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator("html")).toHaveClass(colorScheme === "dark" ? /dark/ : /^(?!.*dark)/);
    await settings.getByRole("button", { name: "Close test" }).focus();
    await expect(diagnostic.getByRole("status")).toHaveCount(0);
    await area.scrollIntoViewIfNeeded();
    await area.focus();
    await area.press("Shift");
    await expect(area).toBeFocused();
    await expect(diagnostic.getByRole("status")).toHaveCount(0);
    await page.screenshot({ path: join(evidence, `${host}-${colorScheme}-waiting.png`) });
    await area.press("Control+Shift+F8");
    await expect(diagnostic.getByRole("status")).toContainText("F8");
    await page.screenshot({ path: join(evidence, `${host}-${colorScheme}-received.png`) });
    const violations = await settings.evaluate(async (element) => {
      const axe: unknown = Reflect.get(window, "axe");
      if (!axe || typeof axe !== "object" || !("run" in axe) || typeof axe.run !== "function")
        throw new Error("axe not loaded");
      const result: unknown = await Reflect.apply(axe.run, axe, [
        element,
        {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
        },
      ]);
      if (!result || typeof result !== "object" || !("violations" in result))
        throw new Error("axe returned no result");
      return result.violations;
    });
    expect(violations).toEqual([]);
    await settings.getByRole("button", { name: "Close test" }).focus();
    await expect(area).not.toBeFocused();
    await expect(diagnostic.getByRole("status")).toHaveCount(0);
    await page.screenshot({ path: join(evidence, `${host}-${colorScheme}-blurred.png`) });
  }
}

test("Web shortcut test shows only current press, clears on blur/close, and does not save", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-diagnostic-web-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  try {
    core = await startCore(join(root, "core"), "diagnostic-probe");
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await local.signIn(page);
    await page.goto(local.href);
    await page.getByRole("button", { name: "Jump to terminal or Space" }).press("Enter");
    await page
      .getByRole("dialog", { name: "Command palette" })
      .getByRole("button", { name: "Keyboard shortcuts" })
      .press("Enter");
    const settings = page.getByRole("dialog", { name: "Settings" });
    // Opening Settings records a Recent visit (Palette memory) once it settles; that is navigation, not the test.
    const savedSettings = () =>
      page.evaluate(() =>
        JSON.stringify(
          Object.keys(localStorage)
            .filter((key) => !key.startsWith("sigo:palette-memory:"))
            .sort()
            .map((key) => [key, localStorage.getItem(key)]),
        ),
      );
    const before = await savedSettings();
    await settings.getByRole("button", { name: "Test shortcut" }).press("Enter");
    const area = settings.getByRole("button", { name: "Test area" });
    await expect(area).toBeFocused();
    const apple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.userAgent));
    await area.press(apple ? "Meta+f" : "Control+Shift+F");
    const status = settings.getByRole("status").filter({ hasText: "Search terminal" });
    await expect(status).toContainText("App");
    await expect(status).toContainText("Unavailable now");
    await expect(settings).toBeVisible();
    await expect(page.getByRole("region", { name: "Search current terminal" })).toHaveCount(0);

    const probe = "SIGO_DIAGNOSTIC_CODE_4C9B";
    let exposed = false;
    const onConsole = (message: import("@playwright/test").ConsoleMessage) => {
      if (message.text().includes(probe)) exposed = true;
    };
    const onRequest = (request: import("@playwright/test").Request) => {
      if (request.url().includes(probe) || request.postData()?.includes(probe)) exposed = true;
    };
    page.on("console", onConsole);
    page.on("request", onRequest);
    await area.evaluate((element, code) => {
      element.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "F8",
          code,
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, probe);
    await expect(settings.getByRole("status").filter({ hasText: "F8" })).toBeVisible();
    await expect(status).toHaveCount(0);
    expect(exposed).toBe(false);
    page.off("console", onConsole);
    page.off("request", onRequest);

    await page.keyboard.press("Tab");
    await expect(area).not.toBeFocused();
    await expect(settings.getByRole("status").filter({ hasText: "F8" })).toHaveCount(0);
    await settings.getByRole("button", { name: "Close test" }).click();
    await expect(settings.getByRole("button", { name: "Test shortcut" })).toBeFocused();
    await settings.getByRole("button", { name: "Test shortcut" }).press("Enter");
    await expect(area).toBeFocused();
    await expect(settings.getByRole("status").filter({ hasText: "F8" })).toHaveCount(0);
    expect(await savedSettings()).toBe(before);
    await captureDiagnosticEvidence(page, "web");
    await settings.getByRole("button", { name: "Close settings" }).press("Enter");
    await page.getByRole("link", { name: "diagnostic-probe", exact: true }).click();
    const output = page.getByRole("region", { name: "Terminal screen" });
    await expect(page.getByText("Observing · type to take control")).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole("textbox", { name: "Terminal input" })).toBeFocused({
      timeout: 20_000,
    });
    const beforeActivation = await core.probe();
    await output.press("Enter");
    await expect.poll(async () => (await core!.probe()).keys).toBe(beforeActivation.keys + "0d");
    const beforeInput = await core.probe();
    await page.keyboard.press("x");
    await expect.poll(async () => (await core!.probe()).keys).toBe(beforeInput.keys + "78");
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("桌面试按焦点内不缩放，离开后同一组合只缩放一次 @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" ||
      !process.env.SIGO_TEST_HC ||
      process.platform !== "darwin",
    "需要 macOS 图形会话、Electron 与真实隔离 core。",
  );
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-diagnostic-desktop-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(join(root, "core"), "diagnostic-desktop");
    await seedSinglePaneSpace(core.socketPath);
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: core.socketPath } });
    const desktop = app;
    const page = await desktop.firstWindow();
    await page.getByRole("button", { name: "Jump to terminal or Space" }).press("Enter");
    await page
      .getByRole("dialog", { name: "Command palette" })
      .getByRole("button", { name: "Keyboard shortcuts" })
      .press("Enter");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByRole("button", { name: "Test shortcut" }).press("Enter");
    const area = settings.getByRole("button", { name: "Test area" });
    await expect(area).toBeFocused();
    const zoom = () =>
      desktop.evaluate(
        ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.zoomLevel,
      );
    const before = await zoom();
    await nativeKey(desktop, "Escape", ["shift"]);
    await expect(settings).toBeVisible();
    await expect(
      settings.getByRole("status").filter({ hasText: "Back to output area" }),
    ).toBeVisible();
    await settings.getByLabel("Preview context").selectOption("workbench");
    await area.focus();
    const beforeUrl = page.url();
    await nativeKey(desktop, "Tab", ["control"]);
    await expect(settings.getByRole("status").filter({ hasText: "Next tab" })).toBeVisible();
    expect(page.url()).toBe(beforeUrl);
    expect(await zoom()).toBe(before);
    await nativeKey(desktop, "=", ["meta"]);
    await expect(settings.getByRole("status").filter({ hasText: "Handled by host" })).toBeVisible();
    expect(await zoom()).toBe(before);
    const search = settings.getByRole("searchbox", { name: "Search by action, key, or scope" });
    await search.focus();
    await expect(search).toBeFocused();
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
    await expect
      .poll(() =>
        desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isFocused()),
      )
      .toBe(true);
    await page.evaluate(() => {
      const deliveries: Array<{
        trusted: boolean;
        activeId: string | null;
        activeTag: string | null;
        diagnostic: boolean;
        focused: boolean;
      }> = [];
      Reflect.set(window, "__sigoDiagnosticProbe", deliveries);
      window.addEventListener(
        "keydown",
        (event) => {
          if (event.key !== "=" || !event.metaKey) return;
          const active = document.activeElement;
          deliveries.push({
            trusted: event.isTrusted,
            activeId: active?.id ?? null,
            activeTag: active?.tagName ?? null,
            diagnostic: active?.hasAttribute("data-shortcut-diagnostic-active") ?? false,
            focused: document.hasFocus(),
          });
        },
        true,
      );
    });
    await desktop.evaluate(({ ipcMain, BrowserWindow }) => {
      const handlers: unknown = Reflect.get(ipcMain, "_invokeHandlers");
      if (!(handlers instanceof Map)) throw new Error("无法观察桌面缩放 IPC");
      const original: unknown = handlers.get("workbench-page-zoom");
      if (typeof original !== "function") throw new Error("未找到桌面缩放 IPC");
      const observations: Array<{ focused: boolean }> = [];
      Reflect.set(globalThis, "__sigoZoomProbe", observations);
      handlers.set("workbench-page-zoom", (...args: unknown[]) => {
        observations.push({ focused: BrowserWindow.getAllWindows()[0]?.isFocused() ?? false });
        return Reflect.apply(original, ipcMain, args);
      });
    });
    let deliveries: unknown;
    let ipc: unknown;
    try {
      await nativeKey(desktop, "=", ["meta"]);
      await expect.poll(zoom).toBe(before + 0.5);
      await expect(search).toBeFocused();
    } finally {
      deliveries = await page.evaluate(() => Reflect.get(window, "__sigoDiagnosticProbe"));
      ipc = await desktop.evaluate(() => Reflect.get(globalThis, "__sigoZoomProbe"));
      writeFileSync(
        join(evidenceDir("SIGO-244"), "desktop-zoom-transport.json"),
        JSON.stringify({ deliveries, ipc }, null, 2),
      );
    }
    expect(deliveries).toEqual([
      {
        trusted: true,
        activeId: "keyboard-action-search",
        activeTag: "INPUT",
        diagnostic: false,
        focused: true,
      },
    ]);
    expect(ipc).toEqual([{ focused: true }]);
    await captureDiagnosticEvidence(page, "desktop");
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
