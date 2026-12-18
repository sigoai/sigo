// Verifies download, cancel, reject, replace, refresh, and restart for the current device's full config via public settings.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import type { ShortcutOverride } from "#test-fixtures/keymap";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { cleanUp, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import { startLocalEnvironment } from "./local-environment.ts";
import {
  calibratedExitKey,
  preferenceLocks,
  seedTerminalKeyboardCalibration,
  withPreferenceLock,
} from "./terminal-keyboard-fixture.ts";
import { webKeyboardExpectationsFor } from "./web-keyboard-expectations.ts";

const sidebarBinding = {
  action: "toggle-sidebar",
  kind: "bind",
  scope: "terminal",
  trigger: { kind: "physical", code: "KeyY", modifiers: ["Control", "Shift"] },
};
const bareBinding = {
  ...sidebarBinding,
  trigger: { kind: "character", key: "a", modifiers: [] },
  allowProgramInput: true,
};

function configKey(page: Page, host: "web" | "desktop") {
  return page.evaluate((host) => {
    const ua = navigator.userAgent;
    const platform = /Macintosh/.test(ua)
      ? "macos"
      : /Windows/.test(ua)
        ? "windows"
        : /Linux/.test(ua)
          ? "linux"
          : "other";
    return { platform, key: `sigo:keyboard:${host}:${platform}` };
  }, host);
}

function rawPreferences(page: Page, key: string) {
  return page.evaluate((key) => localStorage.getItem(key), key);
}

function settings(page: Page) {
  return page.getByRole("dialog", { name: "Settings", exact: true });
}

async function openImport(page: Page) {
  const opener = settings(page).getByRole("button", { name: "Import..." });
  await opener.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Import keyboard configuration" });
  await expect(dialog).toBeVisible();
  return { opener, dialog, apply: dialog.getByRole("button", { name: "Apply configuration" }) };
}

async function chooseBackup(page: Page, value: unknown) {
  await page.getByLabel("Keyboard configuration file").setInputFiles({
    name: "sigo-keyboard.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(value)),
  });
}

function evidencePath(testInfo: TestInfo, filename: string) {
  const path = process.env.SIGO_EVIDENCE_DIR
    ? join(process.env.SIGO_EVIDENCE_DIR, filename)
    : testInfo.outputPath(filename);
  mkdirSync(dirname(path), { recursive: true });
  return path;
}

test("Web 下载备份、取消和拒绝零变更，解决冲突后整份应用并在刷新后生效", async ({
  page,
  browserName,
}, testInfo) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要真实隔离 core");
  test.setTimeout(75_000);
  const root = mkdtempSync("/tmp/sigo-backup-web-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  let second: Page | undefined;
  try {
    core = await startCore(join(root, "core"), "backup-web-probe");
    await seedSinglePaneSpace(core.socketPath);
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await local.signIn(page);
    await seedTerminalKeyboardCalibration(page, local.origin);
    await page.addInitScript({
      path: createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
    });
    await page.goto(new URL("?settings=keyboard", local.href).href);
    const { platform, key } = await configKey(page, "web");
    const keyboard = await webKeyboardExpectationsFor(page);
    const original = await rawPreferences(page, key);

    const downloaded = page.waitForEvent("download");
    await settings(page).getByRole("button", { name: "Export", exact: true }).press("Enter");
    const file = await (await downloaded).path();
    const backup = {
      version: 3,
      platform,
      host: "web",
      autoCopy: false,
      bindings: [],
      ...(platform === "macos" && { optionMode: "native" }),
    };
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(backup);
    writeFileSync(evidencePath(testInfo, `web-${browserName}-export.json`), readFileSync(file));

    const changed = {
      ...backup,
      autoCopy: true,
      bindings: [
        sidebarBinding,
        { ...sidebarBinding, action: "terminal-search" },
        { action: "future-action", kind: "disabled", scope: "terminal" },
      ],
    };
    const { opener, dialog, apply } = await openImport(page);
    await chooseBackup(page, changed);
    await expect(dialog.getByText("Unknown action; disabled.")).toBeVisible();
    // Conflict copy follows the platform keymap (PC platforms also conflict with Split right / Split down defaults).
    // Command titles as the import dialog names them.
    const titles: Partial<Record<string, string>> = {
      "terminal-search": "Search terminal",
      "split-right": "Split right",
      "split-down": "Split down",
      "toggle-sidebar": "Collapse sidebar",
    };
    const conflicts = keyboard
      .conflictIds("toggle-sidebar", [
        sidebarBinding,
        { ...sidebarBinding, action: "terminal-search" },
      ] as ShortcutOverride[])
      .map((id) => titles[id] ?? id);
    expect(conflicts).toContain("Search terminal");
    await expect(
      dialog.getByText(`Conflicting actions: ${conflicts.join(", ")}`, { exact: true }),
    ).toBeVisible();
    await expect(apply).toBeDisabled();
    await snapshotPreview(page, dialog, testInfo, browserName);
    await dialog.getByRole("button", { name: "Cancel" }).press("Escape");
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
    expect(await rawPreferences(page, key)).toBe(original);

    await openImport(page);
    await chooseBackup(page, { ...changed, version: 87 });
    await expect(dialog.getByRole("alert")).toContainText("version is not supported");
    await expect(apply).toBeDisabled();
    expect(await rawPreferences(page, key)).toBe(original);

    await chooseBackup(page, {
      ...backup,
      bindings: [bareBinding],
    });
    await expect(
      dialog.getByRole("checkbox", { name: "Confirm Collapse sidebar may override program input" }),
    ).not.toBeChecked();
    await expect(apply).toBeDisabled();

    second = await page.context().newPage();
    await second.goto(page.url());
    const secondAutoCopy = second.getByRole("switch", { name: "Copy on select" });
    await expect(secondAutoCopy).not.toBeChecked();
    await chooseBackup(page, changed);
    await dialog.getByRole("checkbox", { name: "Import Search terminal" }).uncheck();
    await expect(apply).toBeEnabled();
    await secondAutoCopy.click();
    await expect(secondAutoCopy).toBeChecked();
    const concurrent = await rawPreferences(second, key);
    expect(JSON.parse(concurrent ?? "null")).toEqual({
      version: 2,
      host: "web",
      platform,
      autoCopy: true,
      terminalExit: "F12",
    });
    await apply.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText(
      "Keyboard settings were changed elsewhere",
    );
    expect(await rawPreferences(page, key)).toBe(concurrent);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await secondAutoCopy.click();
    await expect(secondAutoCopy).not.toBeChecked();

    await openImport(page);
    await chooseBackup(page, changed);
    await dialog.getByRole("checkbox", { name: "Import Search terminal" }).uncheck();
    await apply.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(settings(page).getByRole("status")).toHaveText(
      "Imported keyboard configuration applied.",
    );
    const expected = {
      ...backup,
      autoCopy: true,
      terminalExit: "F12",
      bindings: [sidebarBinding],
    };
    expect(JSON.parse((await rawPreferences(page, key)) ?? "null")).toEqual(expected);
    await expect(secondAutoCopy).toBeChecked();
    expect(await rawPreferences(second, key)).toBe(await rawPreferences(page, key));
    await page.reload();
    expect(JSON.parse((await rawPreferences(page, key)) ?? "null")).toEqual(expected);

    await settings(page).getByRole("button", { name: "Close settings" }).press("Enter");
    await page.getByRole("link", { name: "backup-web-probe", exact: true }).click();
    const output = page.getByRole("region", { name: "Terminal screen" });
    await output.press("Enter");
    await expect(output).toHaveAttribute("data-terminal-input-active", "true");
    const before = await core.probe();
    await page.keyboard.press("Control+Shift+y");
    await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
    await page.keyboard.press("x");
    const probe = core.probe;
    await expect.poll(async () => (await probe()).keys).toBe(before.keys + "78");
    await page.keyboard.press(calibratedExitKey);
    await expect(output).toBeFocused();
    const after = await probe();
    expect(after.pid).toBe(before.pid);

    await page.getByRole("button", { name: "Expand sidebar" }).click();
    await openKeyboardSettings(page);
    const bare = await openImport(page);
    await chooseBackup(page, { ...backup, bindings: [bareBinding] });
    await expect(bare.apply).toBeDisabled();
    const confirmation = bare.dialog.getByRole("checkbox", {
      name: "Confirm Collapse sidebar may override program input",
    });
    await confirmation.check();
    await expect(bare.apply).toBeEnabled();
    expect((await probe()).keys).toBe(after.keys);
    expect(JSON.parse((await rawPreferences(page, key)) ?? "null")).toEqual(expected);
    await bare.apply.press("Enter");
    await expect(bare.dialog).toBeHidden();
    expect(JSON.parse((await rawPreferences(page, key)) ?? "null")).toEqual({
      ...backup,
      terminalExit: "F12",
      bindings: [bareBinding],
    });
    await settings(page).getByRole("button", { name: "Close settings" }).press("Enter");
    await expect(page.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();
    await output.press("Enter");
    await expect(output).toHaveAttribute("data-terminal-input-active", "true");
    await page.keyboard.press("a");
    await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
    expect((await probe()).keys).toBe(after.keys);
    // Collapsing the sidebar may recompute the grid; archive observed results with the PTY probe.
    writeFileSync(
      evidencePath(testInfo, `web-${browserName}-probe.json`),
      JSON.stringify({ before, after }),
    );
  } finally {
    await cleanUp(
      () => second?.close(),
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("两个同源窗口同时确认时只提交一份完整配置", async ({ page }) => {
  const root = mkdtempSync("/tmp/sigo-backup-race-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  let second: Page | undefined;
  try {
    core = await startCore(join(root, "core"), "backup-race-probe");
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await local.signIn(page);
    await seedTerminalKeyboardCalibration(page, local.origin);
    await page.goto(new URL("?settings=keyboard", local.href).href);
    const { platform, key } = await configKey(page, "web");
    const original = await rawPreferences(page, key);
    const other = await page.context().newPage();
    second = other;
    await other.goto(page.url());
    const base = { version: 3, host: "web", platform, autoCopy: true };
    // Use a character trigger: physical keycodes without a keyboard layout (headless Linux Chromium) can produce arbitrary
    // characters that conflict with default character shortcuts and block applying in preview; this test verifies concurrent
    // confirmation, not keyboard layout.
    const winner = {
      ...base,
      bindings: [
        {
          ...sidebarBinding,
          trigger: { kind: "character", key: "y", modifiers: ["Control", "Shift"] },
        },
      ],
    };
    const loser = {
      ...base,
      autoCopy: false,
      bindings: [{ action: "terminal-search", kind: "unbound", scope: "terminal" }],
    };
    const firstPreview = await openImport(page);
    const secondPreview = await openImport(other);
    await chooseBackup(page, winner);
    await chooseBackup(other, loser);
    await expect(firstPreview.apply).toBeEnabled();
    await expect(secondPreview.apply).toBeEnabled();

    await withPreferenceLock(page, key, async () => {
      await firstPreview.apply.press("Enter");
      await secondPreview.apply.press("Enter");
      expect(await rawPreferences(page, key)).toBe(original);
      expect(await rawPreferences(other, key)).toBe(original);
      await expect.poll(() => preferenceLocks(page, key, "pending")).toBe(2);
    });
    await expect(firstPreview.dialog).toBeHidden();
    await expect(secondPreview.dialog.getByRole("alert")).toContainText(
      "Keyboard settings were changed elsewhere",
    );
    expect(JSON.parse((await rawPreferences(page, key)) ?? "null")).toEqual({
      ...winner,
      terminalExit: "F12",
    });
    expect(await rawPreferences(other, key)).toBe(await rawPreferences(page, key));
  } finally {
    await cleanUp(
      () => second?.close(),
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

async function snapshotPreview(
  page: Page,
  dialog: ReturnType<Page["getByRole"]>,
  testInfo: TestInfo,
  browserName: string,
) {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await dialog.screenshot({
      path: evidencePath(testInfo, `web-${browserName}-preview-${colorScheme}.png`),
    });
  }
  const violations = await dialog.evaluate(async (node) => {
    const axe: unknown = Reflect.get(window, "axe");
    if (!axe || typeof axe !== "object" || !("run" in axe) || typeof axe.run !== "function") {
      throw new Error("axe 尚未加载");
    }
    const result: unknown = await Reflect.apply(axe.run, axe, [
      node,
      { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } },
    ]);
    if (!result || typeof result !== "object" || !("violations" in result)) {
      throw new Error("axe 未返回检测结果");
    }
    return result.violations;
  });
  expect(violations).toEqual([]);
}

test("等待提交期间布局变化或离开编辑时保留原配置和后续编辑焦点", async ({ page }) => {
  const root = mkdtempSync("/tmp/sigo-backup-layout-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  try {
    core = await startCore(join(root, "core"), "backup-layout-probe");
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await local.signIn(page);
    await seedTerminalKeyboardCalibration(page, local.origin);
    await page.addInitScript(() => {
      const keyboard = new EventTarget();
      let mapped = "y";
      let holdRead = false;
      Object.defineProperty(keyboard, "getLayoutMap", {
        value: async () => {
          if (holdRead) {
            document.documentElement.dataset.testKeyboardLayout = "pending";
            await new Promise<void>((release) =>
              window.addEventListener("sigo-test-release-layout", () => release(), { once: true }),
            );
          }
          return new Map([["KeyY", mapped]]);
        },
      });
      Object.defineProperty(navigator, "keyboard", { value: keyboard });
      window.addEventListener("sigo-test-layout-change", () => {
        mapped = "z";
        keyboard.dispatchEvent(new Event("layoutchange"));
      });
      window.addEventListener("sigo-test-hold-layout", () => {
        holdRead = true;
        // An explicit layout change invalidates the mapping before the browser can return it.
        keyboard.dispatchEvent(new Event("layoutchange"));
      });
      window.addEventListener("sigo-test-release-layout", () => {
        holdRead = false;
      });
    });
    await page.goto(new URL("?settings=keyboard", local.href).href);
    const { key, platform } = await configKey(page, "web");
    const before = await rawPreferences(page, key);
    const preview = await openImport(page);
    await chooseBackup(page, {
      version: 3,
      platform,
      host: "web",
      autoCopy: true,
      bindings: [sidebarBinding],
    });
    await expect(preview.apply).toBeEnabled();
    await withPreferenceLock(page, key, async () => {
      await preview.apply.press("Enter");
      await expect.poll(() => preferenceLocks(page, key, "pending")).toBe(1);
      await page.evaluate(() => window.dispatchEvent(new Event("sigo-test-layout-change")));
    });
    await expect.poll(() => preferenceLocks(page, key, "held")).toBe(0);
    expect(await rawPreferences(page, key)).toBe(before);
    await expect(preview.dialog.getByRole("alert")).toContainText(
      "Keyboard layout or capabilities changed",
    );
    await preview.dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(preview.dialog).toBeHidden();

    const pending = await openImport(page);
    await chooseBackup(page, {
      version: 3,
      platform,
      host: "web",
      autoCopy: true,
      bindings: [sidebarBinding],
    });
    await expect(pending.apply).toBeEnabled();
    try {
      await withPreferenceLock(page, key, async () => {
        await pending.apply.press("Enter");
        await expect.poll(() => preferenceLocks(page, key, "pending")).toBe(1);
        await page.evaluate(() => window.dispatchEvent(new Event("sigo-test-hold-layout")));
        await expect(page.locator("html")).toHaveAttribute("data-test-keyboard-layout", "pending");
      });
      await expect.poll(() => preferenceLocks(page, key, "held")).toBe(0);
      expect(await rawPreferences(page, key)).toBe(before);
      await expect(pending.dialog.getByRole("alert")).toContainText(
        "Keyboard layout or capabilities changed",
      );
    } finally {
      await page.evaluate(() => window.dispatchEvent(new Event("sigo-test-release-layout")));
    }
    await pending.dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(pending.dialog).toBeHidden();

    const editorA = settings(page).getByRole("region", {
      name: "Edit the Collapse sidebar shortcut",
    });
    const openerB = settings(page).getByRole("button", {
      name: "Edit the Search terminal shortcut",
    });
    await settings(page)
      .getByRole("button", { name: "Edit the Collapse sidebar shortcut" })
      .press("Enter");
    await withPreferenceLock(page, key, async () => {
      await editorA.getByRole("button", { name: "Other options" }).press("Enter");
      await page.getByRole("menuitem", { name: "Disable shortcut" }).press("Enter");
      await expect(editorA).toHaveAttribute("aria-busy", "true");
      await expect.poll(() => preferenceLocks(page, key, "pending")).toBe(1);
      await openerB.press("Enter");
    });
    await expect.poll(() => preferenceLocks(page, key, "held")).toBe(0);
    const editorB = settings(page).getByRole("region", {
      name: "Edit the Search terminal shortcut",
    });
    await expect(editorB).toBeVisible();
    // An open editor's toggle reads "Close" and its name says so (WCAG 2.5.3).
    await expect(
      settings(page).getByRole("button", { name: "Close the Search terminal shortcut editor" }),
    ).toBeFocused();
    expect(await rawPreferences(page, key)).toBe(before);

    const search = settings(page).getByRole("searchbox", {
      name: "Search by action, key, or scope",
    });
    await withPreferenceLock(page, key, async () => {
      await editorB.getByRole("button", { name: "Other options" }).press("Enter");
      await page.getByRole("menuitem", { name: "Disable shortcut" }).press("Enter");
      await expect.poll(() => preferenceLocks(page, key, "pending")).toBe(1);
      await search.focus();
    });
    await expect(editorB).toBeHidden();
    await expect(search).toBeFocused();
    expect(JSON.parse((await rawPreferences(page, key)) ?? "null")).toEqual({
      version: 3,
      platform,
      host: "web",
      terminalExit: "F12",
      autoCopy: false,
      bindings: [{ action: "terminal-search", scope: "terminal", kind: "disabled" }],
    });
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("退出 Web 账号保留独立的整份键盘配置", async ({ page }) => {
  const site = await startAccountSite();
  try {
    const account = await createTestAccount(await site.service.d1());
    await signInAs(page, site.service, account.sessionToken);
    const home = new URL(site.webOrigin);
    home.searchParams.set("service", site.service.origin.origin);
    await page.goto(home.href);
    await expect(page.getByRole("heading", { name: "My computers" })).toBeVisible();
    const { key, platform } = await configKey(page, "web");
    const raw = JSON.stringify({
      version: 3,
      host: "web",
      platform,
      autoCopy: true,
      terminalExit: "F9",
      bindings: [sidebarBinding],
    });
    await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), { key, raw });
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
    expect(await rawPreferences(page, key)).toBe(raw);
  } finally {
    await site.dispose();
  }
});

test("Web browser without cross-window locks explains limitations and preserves exit key", async ({
  page,
}) => {
  const root = mkdtempSync("/tmp/sigo-backup-without-locks-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  try {
    core = await startCore(join(root, "core"), "backup-fallback-probe");
    await seedSinglePaneSpace(core.socketPath);
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await local.signIn(page);
    await seedTerminalKeyboardCalibration(page, local.origin);
    await page.addInitScript(() => Object.defineProperty(navigator, "locks", { value: undefined }));
    await page.goto(new URL("?settings=keyboard", local.href).href);
    const { key, platform } = await configKey(page, "web");
    await expect(
      settings(page).getByText(/The current host cannot coordinate saves across multiple windows/),
    ).toBeVisible();
    await expect(settings(page).getByRole("button", { name: "Import..." })).toBeDisabled();
    await expect(
      settings(page).getByRole("button", { name: "Restore defaults..." }),
    ).toBeDisabled();
    await expect(settings(page).getByRole("button", { name: "Export", exact: true })).toBeEnabled();
    const clipboard = page.getByRole("switch", { name: "Copy on select" });
    await clipboard.click();
    await expect(clipboard).toBeChecked();
    const sidebarEdit = settings(page).getByRole("button", {
      name: "Edit the Collapse sidebar shortcut",
    });
    const sidebarEditor = settings(page).getByRole("region", {
      name: "Edit the Collapse sidebar shortcut",
    });
    await sidebarEdit.press("Enter");
    await sidebarEditor.getByRole("button", { name: "Other options" }).press("Enter");
    await page.getByRole("menuitem", { name: "Disable shortcut" }).press("Enter");
    await expect(sidebarEditor).toBeHidden();
    await sidebarEdit.press("Enter");
    await sidebarEditor.getByRole("button", { name: "Other options" }).press("Enter");
    await page.getByRole("menuitem", { name: "Reset action to default" }).press("Enter");
    await expect(sidebarEditor).toBeHidden();
    await settings(page).getByRole("button", { name: "Close settings" }).press("Enter");
    await page.getByRole("link", { name: "backup-fallback-probe", exact: true }).click();
    const output = page.getByRole("region", { name: "Terminal screen" });
    await output.press("Enter");
    await expect(output).toHaveAttribute("data-terminal-input-active", "true");
    await page.keyboard.press(calibratedExitKey);
    await expect(output).toBeFocused();
    expect(JSON.parse((await rawPreferences(page, key)) ?? "null")).toEqual({
      version: 3,
      host: "web",
      platform,
      autoCopy: true,
      terminalExit: "F12",
      bindings: [],
    });
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("桌面确认导入后重启仍有有效绑定，单项与全部恢复同步菜单 @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !process.env.SIGO_TEST_HC,
    "需要 Electron 图形会话及真实隔离 core",
  );
  test.setTimeout(75_000);
  const testInfo = test.info();
  const root = mkdtempSync("/tmp/sigo-backup-desktop-");
  const socket = join(root, "herdr-core", "default.sock");
  const options = { env: { HC_SOCKET: socket } };
  const hint = process.platform === "darwin" ? "⌃⇧KeyY" : "Ctrl+Shift+KeyY";
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(join(root, "core"), "backup-desktop-probe", socket);
    app = await launchDesktop(root, undefined, options);
    let page = await app.firstWindow();
    await openKeyboardSettings(page);
    const { platform, key } = await configKey(page, "desktop");
    const backup = {
      version: 3,
      host: "desktop",
      platform,
      autoCopy: true,
      bindings: [sidebarBinding],
    };
    const first = await openImport(page);
    await chooseBackup(page, backup);
    await expect(first.apply).toBeEnabled();
    await first.apply.click();
    await expect(first.dialog).toBeHidden();
    const saved = await rawPreferences(page, key);
    expect(JSON.parse(saved ?? "null")).toEqual(backup);

    await closeDesktopWindow(app);
    await app.close();
    app = undefined;
    app = await launchDesktop(root, undefined, options);
    page = await app.firstWindow();
    await page.getByRole("link", { name: "backup-desktop-probe", exact: true }).click();
    const output = page.getByRole("region", { name: "Terminal screen" });
    expect(await rawPreferences(page, key)).toBe(saved);
    await expect.poll(() => sidebarMenuLabel(app!)).toContain(hint);

    await output.focus();
    await nativeKey(app, "Enter");
    await expect(output).toHaveAttribute("data-terminal-input-active", "true");
    const before = await core.probe();
    await nativeKey(app, "Y", ["control", "shift"]);
    await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
    await nativeKey(app, "Escape", ["shift"]);
    await expect(output).toBeFocused();
    const after = await core.probe();
    expect(after.keys).toBe(before.keys);
    expect(after.pid).toBe(before.pid);
    writeFileSync(
      evidencePath(testInfo, "desktop-probe.json"),
      JSON.stringify({ before, after, saved }),
    );

    await expect.poll(() => sidebarMenuLabel(app!)).toContain("Expand sidebar");
    await page.getByRole("button", { name: "Expand sidebar" }).click();
    await openKeyboardSettings(page);
    const search = settings(page).getByRole("searchbox", {
      name: "Search by action, key, or scope",
    });
    await search.fill("Collapse sidebar");
    await settings(page)
      .getByRole("button", { name: "Edit the Collapse sidebar shortcut" })
      .press("Enter");
    await settings(page).getByRole("button", { name: "Other options" }).press("Enter");
    await page.getByRole("menuitem", { name: "Reset action to default" }).press("Enter");
    await expect.poll(() => sidebarMenuLabel(app!)).not.toContain(hint);
    expect(JSON.parse((await rawPreferences(page, key)) ?? "null")).toEqual({
      ...backup,
      bindings: [],
    });

    await settings(page).getByRole("button", { name: "Restore defaults..." }).press("Enter");
    const confirmation = page.getByRole("alertdialog", { name: "Restore all defaults?" });
    await expect(confirmation.getByText(/Shift\+Escape/)).toBeVisible();
    await confirmation.screenshot({ path: evidencePath(testInfo, "desktop-restore.png") });
    await confirmation
      .getByRole("button", { name: "Restore defaults", exact: true })
      .press("Enter");
    await expect(confirmation).toBeHidden();
    expect(JSON.parse((await rawPreferences(page, key)) ?? "null")).toEqual({
      ...backup,
      autoCopy: false,
      bindings: [],
    });
  } finally {
    await cleanUp(
      () => app && closeDesktopWindow(app),
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

async function closeDesktopWindow(app: Awaited<ReturnType<typeof launchDesktop>>) {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await expect.poll(() => app.windows().length).toBe(0);
}

async function openKeyboardSettings(page: Page) {
  await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
  await page
    .getByRole("dialog", { name: "Command palette" })
    .getByRole("button", { name: "Keyboard shortcuts" })
    .click();
}

function sidebarMenuLabel(app: Awaited<ReturnType<typeof launchDesktop>>) {
  return app.evaluate(
    ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("toggle-sidebar")?.label,
  );
}
