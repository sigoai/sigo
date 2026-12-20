import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { cleanUp, evidenceDir, layoutRpc, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import { localTakes, startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { takeFromOtherViewer } from "./records-channel.ts";
import { openWorkbenchTerminal, terminalShareUrl, waitForScene } from "./scene-fixture.ts";
import {
  calibratedExitKey,
  preferenceLocks,
  withPreferenceLock,
} from "./terminal-keyboard-fixture.ts";

test("Web 未校准也能点一下终端就输入，标题栏只有一行，校准后退出键回到输出区", async ({ page }) => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-keyboard-access-");
  const evidence = evidenceDir("SIGO-229");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "keyboard-probe", undefined, {
      sceneMarkers: "one-shot",
    });
    const probe = core.probe;
    await layoutRpc(core.socketPath, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "keyboard-space",
            name: "试按",
            folder: "",
            tabs: [
              {
                id: "keyboard-tab",
                name: "键盘",
                root: { id: "keyboard-pane", type: "block", content: { terminal: "t7" } },
              },
            ],
          },
        ],
      },
    });
    local = await startLocalEnvironment({
      root,
      coreSocket: core.socketPath,
      uncalibratedKeyboard: true,
    });
    await local.signIn(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(local.href);
    const output = page.getByRole("region", { name: "Terminal screen" });
    const input = page.getByRole("textbox", { name: "Terminal input" });
    const menu = page.getByRole("button", { name: "Pane menu" });
    await waitForScene(page, { until: "interactive", target: page.locator("body") });

    // Matches Herdr App: no bottom keyboard hint bar, title bar never wraps, and `Terminal | Chat` lives in the pane menu.
    await expect(page.getByRole("button", { name: "Enter terminal input" })).toHaveCount(0);
    await expect(page.getByRole("group", { name: "View" })).toHaveCount(0);
    const head = page.locator('[data-slot="pane-card-head"]');
    expect(await head.evaluate((element) => getComputedStyle(element).flexWrap)).toBe("nowrap");

    // Typing works directly even with an uncalibrated exit key: clicking the screen focuses terminal input.
    const before = await probe();
    await output.locator("canvas").click();
    await expect(input).toBeFocused();
    await page.keyboard.type("a");
    await expect.poll(async () => (await probe()).keys).toBe("61");
    await page.screenshot({ path: join(evidence, "access-web-direct-input.png") });

    // Pressing Enter in the output region enters input; Shift+Enter jumps straight to the pane menu in the title bar.
    await output.focus();
    await expect(output).toBeFocused();
    await page.keyboard.press("Shift+Enter");
    await expect(menu).toBeFocused();
    await menu.press("Enter");
    const opened = page.getByRole("menu", { name: "Pane menu" });
    await expect(opened).toBeVisible();
    await expect(
      opened.getByRole("menuitemradio", { name: "Terminal", exact: true }),
    ).toBeChecked();
    await expect(opened.getByRole("menuitemradio", { name: /Chat/ })).toBeDisabled();
    await page.keyboard.press("Escape");
    await output.focus();
    await output.press("Enter");
    await expect(input).toBeFocused();
    await page.keyboard.type("b");
    await expect.poll(async () => (await probe()).keys).toBe("6162");

    // After calibrating the exit key in shortcut settings, pressing it while typing returns to the output region.
    await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
    await page
      .getByRole("dialog", { name: "Command palette" })
      .getByRole("button", { name: "Keyboard shortcuts" })
      .press("Enter");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings
      .getByRole("searchbox", { name: "Search shortcuts by name or key" })
      .fill("Return to terminal output");
    // Unbound, the exit key's row offers "Set a key" in place of keycaps.
    await settings.getByRole("button", { name: "Set a key for Return to terminal output" }).click();
    const dialog = page.getByRole("dialog", { name: "Calibrate exit shortcut" });
    const capture = dialog.getByRole("region", { name: "Test exit combination" });
    await expect(capture).toBeFocused();
    const exitKey = calibratedExitKey;
    await capture.press(exitKey);
    await dialog.getByRole("button", { name: "Save exit shortcut" }).press("Enter");
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await output.locator("canvas").click();
    await expect(input).toBeFocused();
    await page.keyboard.type("c");
    await page.keyboard.press(exitKey);
    await expect(output).toBeFocused();
    await expect.poll(async () => (await probe()).keys).toBe("616263");
    expect((await probe()).pid).toBe(before.pid);
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

for (const scenario of ["另一窗口先确认", "原校准区离开"] as const) {
  test(`Web 校准等待保存时，${scenario}后不写入旧确认`, async ({ page }) => {
    const root = mkdtempSync("/tmp/sigo-keyboard-lock-");
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let local: LocalEnvironment | undefined;
    const other = await page.context().newPage();
    try {
      core = await startCore(join(root, "core"), "keyboard-lock-probe", undefined, {
        extraTerminals: ["keyboard-lock-home"],
      });
      const [homeAddress] = core.extraAddresses;
      if (!homeAddress) throw new Error("缺少工作台首页的隔离终端");
      const homeLayout = await layoutRpc(core.socketPath, "doc.set", {
        version: 0,
        value: {
          spaces: [
            {
              id: "keyboard-lock-home",
              name: "校准验收首页",
              folder: "",
              tabs: [
                {
                  id: "keyboard-lock-home-tab",
                  name: "首页",
                  root: {
                    id: "keyboard-lock-home-pane",
                    type: "block",
                    content: { terminal: homeAddress },
                  },
                },
              ],
            },
          ],
        },
      });
      expect(homeLayout.result).toEqual({ version: 1 });
      local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      await local.signIn(page);
      await page.goto(local.href);
      const homeTab = page.getByRole("tab", { name: "首页", exact: true });
      await expect(homeTab).toHaveAttribute("aria-selected", "true");
      await waitForScene(page, {
        until: "interactive",
        target: page.getByRole("region", { name: "keyboard-lock-home terminal", exact: true }),
      });
      const link = page.getByRole("link", { name: "keyboard-lock-probe", exact: true });
      const share = await terminalShareUrl(page, link);
      const openedProbe = (target: Page) =>
        target.getByRole("dialog", { name: "keyboard-lock-probe peek" });
      await openWorkbenchTerminal(page, link, openedProbe(page));
      await other.goto(share.href);
      await waitForScene(other, { until: "interactive", target: openedProbe(other) });
      const key = await page.evaluate(() => {
        const id = Object.keys(localStorage).find((entry) =>
          entry.startsWith("sigo:keyboard:web:"),
        );
        if (!id) throw new Error("缺少校准偏好");
        return id;
      });
      const raw = () => other.evaluate((id) => localStorage.getItem(id), key);
      const before = await raw();
      const calibration = (target: Page) =>
        target.getByRole("dialog", { name: "Calibrate exit shortcut" });
      const save = (target: Page) =>
        calibration(target).getByRole("button", { name: "Save exit shortcut" });

      async function attempt(target: Page, alternate = false) {
        // Exit key calibration entry lives inside keyboard shortcut settings.
        await target.getByRole("button", { name: "Jump to terminal or Space" }).click();
        await target
          .getByRole("dialog", { name: "Command palette" })
          .getByRole("button", { name: "Keyboard shortcuts" })
          .press("Enter");
        const settings = target.getByRole("dialog", { name: "Settings" });
        await settings
          .getByRole("searchbox", { name: "Search shortcuts by name or key" })
          .fill("Return to terminal output");
        await settings.getByRole("button", { name: "Change the exit key" }).click();
        const capture = calibration(target).getByRole("region", { name: "Test exit combination" });
        await capture.press(calibratedExitKey);
        if (alternate) {
          await calibration(target)
            .getByRole("button", { name: "Try another combination" })
            .click();
          await capture.press("Control+Shift+F9");
        }
        await expect(save(target)).toBeVisible();
      }

      if (scenario === "另一窗口先确认") {
        await attempt(page);
        await attempt(other, true);
        await withPreferenceLock(other, key, async () => {
          await save(other).click();
          await expect.poll(() => preferenceLocks(page, key, "pending")).toBe(1);
          await save(page).click();
          await expect.poll(() => preferenceLocks(page, key, "pending")).toBe(2);
          expect(await raw()).toBe(before);
        });
        await expect.poll(() => preferenceLocks(other, key, "held")).toBe(0);
        await expect(calibration(other)).toBeHidden();
        expect(JSON.parse((await raw()) ?? "null")).toMatchObject({ terminalExit: "F9" });
        await expect(calibration(page).getByRole("status")).toContainText("changed elsewhere");
        return;
      }

      await attempt(page, true);
      await withPreferenceLock(other, key, async () => {
        await save(page).click();
        await expect.poll(() => preferenceLocks(other, key, "pending")).toBe(1);
        // Browser back leaves the calibration dialog (settings dialog closes with route); queued request stays in the same document.
        await page.goBack();
        await expect(calibration(page)).toBeHidden();
        await expect.poll(() => preferenceLocks(other, key, "pending")).toBe(1);
      });
      await expect.poll(() => preferenceLocks(other, key, "held")).toBe(0);
      expect(await raw()).toBe(before);
    } finally {
      await cleanUp(
        () => other.close(),
        () => local?.dispose(),
        () => core?.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });
}

test("桌面精确退出键经 Electron 返回同一个真实 PTY @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !process.env.SIGO_TEST_HC,
    "需要 Electron 图形会话及真实隔离 core",
  );
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-desktop-keyboard-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(join(root, "core"), "desktop-keyboard-probe");
    await seedSinglePaneSpace(core.socketPath);
    const probe = core.probe;
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: core.socketPath } });
    const page = await app.firstWindow();
    await page.getByRole("link", { name: "desktop-keyboard-probe", exact: true }).click();
    const output = page.getByRole("region", { name: "Terminal screen" });
    const input = page.getByRole("textbox", { name: "Terminal input" });
    await expect(output.locator("canvas")).toBeVisible();
    await output.focus();
    await nativeKey(app, "Enter");
    await expect(input).toBeFocused();
    await nativeKey(app, "Tab");
    await nativeKey(app, "Escape");
    await expect(input).toBeFocused();
    await expect.poll(async () => (await probe()).keys).toBe("091b");

    for (const extra of ["control", "alt", "meta"] as const) {
      await nativeKey(app, "Escape", ["shift", extra]);
      await expect(input).toBeFocused();
    }
    await page.keyboard.type("a");
    await expect.poll(async () => (await probe()).keys).toMatch(/61$/);
    const before = await probe();
    await nativeKey(app, "Escape", ["shift"]);
    await expect(output).toBeFocused();
    await nativeKey(app, "Enter");
    await expect(input).toBeFocused();
    await page.keyboard.type("b");
    await expect.poll(async () => (await probe()).keys).toBe(`${before.keys}62`);
    const after = await probe();
    expect(after.pid).toBe(before.pid);
    expect(after.grid).toEqual(before.grid);
    await test.info().attach("桌面退出前与返回后的探针读数", {
      body: JSON.stringify({ before, after }, null, 2),
      contentType: "application/json",
    });

    const desktop = app;
    const settings = page.getByRole("dialog", { name: "Settings", exact: true });
    const exitRow = page
      .getByRole("listitem", { includeHidden: true })
      .filter({ hasText: "Return to terminal output" });
    const opener = exitRow.getByRole("button", { name: "Change the exit key" });
    const calibration = page.getByRole("dialog", { name: "Calibrate exit shortcut" });
    const capture = calibration.getByRole("region", { name: "Test exit combination" });
    const save = calibration.getByRole("button", { name: "Save exit shortcut" });
    const f12Bytes = "1b5b32343b367e";

    async function openSettings() {
      await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
      await page
        .getByRole("dialog", { name: "Command palette" })
        .getByRole("button", { name: "Keyboard shortcuts" })
        .click();
    }

    async function enterAfterSettings() {
      await settings.getByRole("button", { name: "Close settings" }).click();
      await output.focus();
      await nativeKey(desktop, "Enter");
      await expect(input).toBeFocused();
    }

    await openSettings();
    await expect(opener).toBeVisible();
    await opener.click();
    await expect(capture).toBeFocused();
    await expect(capture).toContainText("Ctrl + Shift + F12");
    await nativeKey(app, "F12", ["control"]);
    await expect(save).toBeHidden();
    await nativeKey(app, "F12", ["control", "shift"]);
    await expect(save).toBeVisible();
    await expect(exitRow).toContainText("Shift + Escape");
    await calibration.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(opener).toBeFocused();
    await enterAfterSettings();
    await nativeKey(app, "F12", ["control", "shift"]);
    await expect(input).toBeFocused();
    const unconfirmed = { ...after, keys: after.keys + f12Bytes };
    await expect.poll(async () => (await probe()).keys).toBe(unconfirmed.keys);
    await nativeKey(app, "Escape", ["shift"]);
    await expect(output).toBeFocused();

    await openSettings();
    const search = settings.getByRole("searchbox", { name: "Search shortcuts by name or key" });
    await search.fill("Shift + Escape");
    await opener.click();
    await expect(capture).toBeFocused();
    await nativeKey(app, "F12", ["control", "shift"]);
    await save.click();
    await expect(calibration).toBeHidden();
    await expect(opener).toBeHidden();
    await expect(search).toBeFocused();
    await search.fill("");
    await expect(exitRow).toContainText("Ctrl + Shift + F12");

    const diagnostic = settings.getByRole("region", { name: "Shortcut diagnostics" });
    await diagnostic.getByRole("button", { name: "Test shortcut" }).click();
    const diagnosticArea = diagnostic.getByRole("button", { name: "Test area" });
    await expect(diagnosticArea).toBeFocused();
    await nativeKey(app, "F12", ["control", "shift"]);
    await expect(diagnostic.getByRole("status")).toContainText("Terminal: Back to output area");
    await nativeKey(app, "Escape", ["shift"]);
    await expect(diagnostic.getByRole("status")).not.toContainText("Back to output area");
    await diagnostic.getByRole("button", { name: "Close test" }).click();
    await expect(diagnostic.getByRole("status")).toBeHidden();
    await expect(exitRow).toContainText("Ctrl + Shift + F12");

    await settings.getByRole("button", { name: "Import…" }).click();
    const importDialog = page.getByRole("dialog", { name: "Import keyboard configuration" });
    await importDialog.getByLabel("Keyboard configuration file").setInputFiles({
      name: "keyboard.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          version: 3,
          host: "desktop",
          platform: "linux",
          autoCopy: false,
          bindings: [
            {
              action: "toggle-sidebar",
              scope: "terminal",
              kind: "terminal",
              triggers: [{ kind: "named", key: "F12", modifiers: ["Control", "Shift"] }],
            },
            { action: "command-palette", scope: "workbench", kind: "disabled" },
          ],
        }),
      ),
    });
    await expect(
      importDialog.getByText("Reserved for exiting terminal input on this host; disabled."),
    ).toBeVisible();
    await expect(importDialog.getByText(/Local exit calibration is preserved/)).toBeVisible();
    await importDialog.getByRole("button", { name: "Apply configuration" }).click();
    await expect(importDialog).toBeHidden();
    await expect(exitRow).toContainText("Ctrl + Shift + F12");

    await settings.getByRole("button", { name: "Restore…" }).click();
    const restore = page.getByRole("alertdialog", { name: "Restore all defaults?" });
    await expect(restore).toContainText("Ctrl + Shift + F12");
    await restore.getByRole("button", { name: "Restore defaults", exact: true }).click();
    await expect(restore).toBeHidden();
    await page.reload();
    await expect(exitRow).toContainText("Ctrl + Shift + F12");

    await enterAfterSettings();
    await nativeKey(app, "Escape", ["shift"]);
    await expect(input).toBeFocused();
    const beforeReboundExit = { ...unconfirmed, keys: unconfirmed.keys + "1b5b32373b323b32377e" };
    await expect.poll(async () => (await probe()).keys).toBe(beforeReboundExit.keys);
    await nativeKey(app, "F12", ["control", "shift"]);
    await expect(output).toBeFocused();
    await nativeKey(app, "Enter");
    await expect(input).toBeFocused();
    await page.keyboard.type("c");
    const rebound = {
      ...beforeReboundExit,
      keys: `${beforeReboundExit.keys}63`,
    };
    await expect.poll(async () => (await probe()).keys).toBe(rebound.keys);

    await openSettings();
    await opener.click();
    await calibration.getByRole("button", { name: "Try another combination" }).click();
    await expect(capture).toContainText("Shift + Escape");
    await expect(capture).toBeFocused();
    await nativeKey(app, "Escape", ["shift"]);
    await save.click();
    await expect(calibration).toBeHidden();
    await expect(exitRow).toContainText("Shift + Escape");
    await enterAfterSettings();
    await nativeKey(app, "F12", ["control", "shift"]);
    await expect(input).toBeFocused();
    await nativeKey(app, "Escape", ["shift"]);
    await expect(output).toBeFocused();
    const reset = { ...rebound, keys: rebound.keys + f12Bytes };
    await expect.poll(async () => (await probe()).keys).toBe(reset.keys);
    const finalProbe = await probe();
    expect(finalProbe.pid).toBe(before.pid);
    expect(finalProbe.grid).toEqual(before.grid);
    await test.info().attach("桌面换键前、确认后及恢复默认的探针读数", {
      body: JSON.stringify({ unconfirmed, rebound, reset }, null, 2),
      contentType: "application/json",
    });
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("切到另一个标签时，已送达的按键在旧终端收到且只收到一次松开", async ({ page }) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要真实隔离 core 检查按下和松开字节");
  const root = mkdtempSync("/tmp/sigo-keyboard-release-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "release-probe", undefined, {
      mode: "keyboard-events",
      extraTerminals: ["next-probe"],
    });
    const { probe, probeExtra } = core;
    if (!probeExtra) throw new Error("缺少隔离 core 的第二个 PTY 探针");
    const next = core.extraAddresses[0];
    await setKeyboardTabs(core.socketPath, next);
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await local.signIn(page);
    await page.goto(local.href);
    const output = page.getByRole("region", { name: "Terminal screen" });
    await output.press("Enter");
    await expect(page.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    await page.keyboard.down("a");
    await expect.poll(async () => (await probe()).keys).toBe("1b5b393775");
    // Take control goes over the data channel (ADR-0028); read test-build instrumentation and identify the old terminal by address.
    await expect.poll(async () => (await localTakes(page)).length).toBeGreaterThan(0);
    const oldTakes = async () =>
      (await localTakes(page)).filter(({ address }) => address === "t7").length;
    const beforeTakes = await oldTakes();
    // While the primary key is still held, switch scene via the tab's public click handler without moving focus via pointerdown first.
    const nextTab = page.getByRole("tab", { name: "新终端" });
    await nextTab.dispatchEvent("click");
    await expect(nextTab).toHaveAttribute("aria-selected", "true");
    await expect.poll(async () => (await probe()).keys).toBe("1b5b3937751b5b39373b313a3375");
    await page.keyboard.up("a");
    await expect(output).toBeVisible();
    const oldKeys = (await probe()).keys;
    const newKeys = (await probeExtra(0)).keys;
    const afterTakes = await oldTakes();
    expect({ oldKeys, newKeys, afterTakes }).toEqual({
      oldKeys: "1b5b3937751b5b39373b313a3375",
      newKeys: "",
      afterTakes: beforeTakes,
    });
    await test.info().attach("切换前后的旧通道接管数和两个 PTY 的字节", {
      body: JSON.stringify({ beforeTakes, afterTakes, oldKeys, newKeys }),
      contentType: "application/json",
    });
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("DOM 仍聚焦时别处取得输入权，旧按键连发不重新接管", async ({ page }) => {
  test.skip(!process.env.SIGO_TEST_HC, "用另一条数据通道和真实隔离 PTY 核对代次");
  await withKeyboardPane(
    page,
    async (probe) => {
      const input = page.getByRole("textbox", { name: "Terminal input" });
      const takes = () => localTakes(page);
      await page.keyboard.down("a");
      await expect.poll(async () => (await probe()).keys).toBe("1b5b393775");
      const other = await takeFromOtherViewer(page, "t7");
      expect(other.control.take).toBe("taken");
      const lost = page.locator('[data-slot="pane-takeover"]');
      await expect(lost).toBeVisible();
      await expect(input).toBeFocused();
      const before = (await takes()).length;
      await page.keyboard.down("a");
      await page.keyboard.up("a");
      await expect(lost).toBeVisible();
      expect((await takes()).length).toBe(before);
      await page.keyboard.press("b");
      await expect
        .poll(async () => (await probe()).keys)
        .toBe("1b5b3937751b5b3938751b5b39383b313a3375");
      other.channel.close();
    },
    "keyboard-events",
  );
});

async function setKeyboardTabs(socketPath: string, next: string | undefined) {
  if (!next) throw new Error("缺少切换目标的测试终端");
  return layoutRpc(socketPath, "doc.set", {
    version: 0,
    value: {
      spaces: [
        {
          id: "key-space",
          name: "松键",
          folder: "",
          tabs: [
            ["旧终端", "t7"],
            ["新终端", next],
          ].map(([name, terminal], index) => ({
            id: `key-tab-${index}`,
            name,
            root: {
              id: `key-pane-${index}`,
              type: "block",
              content: { terminal },
            },
          })),
        },
      ],
    },
  });
}

test.describe("以 Linux Chromium 客户端验证页面路由", () => {
  test.use({
    userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36",
  });

  test("地址栏与标签键放行而不写 PTY，Ctrl+Shift+E 仍向下拆分", async ({ page }) => {
    await withKeyboardPane(page, async (probe) => {
      const input = page.getByRole("textbox", { name: "Terminal input" });
      const delivered = await input.evaluate((element) => {
        const combos = [
          { key: "F4", code: "F4", ctrlKey: true },
          { key: "e", code: "KeyE", ctrlKey: true },
          { key: "d", code: "KeyD", altKey: true },
          { key: "F6", code: "F6" },
          { key: "F5", code: "F5", ctrlKey: true },
        ];
        return combos.map((combo) =>
          element.dispatchEvent(
            new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...combo }),
          ),
        );
      });
      await page.keyboard.type("a");
      await expect.poll(async () => (await probe()).keys).toMatch(/61$/);
      expect({ delivered, keys: (await probe()).keys }).toEqual({
        delivered: [true, true, true, true, true],
        keys: "61",
      });
      await page.keyboard.press("Control+Shift+e");
      await expect(page.getByRole("dialog", { name: "New terminal" })).toHaveCount(0);
      const outputs = page.getByRole("region", { name: "Terminal screen" });
      await expect(outputs).toHaveCount(2);
      await expect(outputs.last()).toHaveAttribute("data-terminal-input-active", "true");
    });
  });

  test("输入后端正在组字时，缺少 DOM 组字标记的键不能拆分或退出", async ({ page }) => {
    await withKeyboardPane(page, async (probe) => {
      const input = page.getByRole("textbox", { name: "Terminal input" });
      const delivered = await input.evaluate((element) => {
        element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        return [
          { key: "E", code: "KeyE" },
          { key: "F12", code: "F12" },
        ].map((combo) =>
          element.dispatchEvent(
            new KeyboardEvent("keydown", {
              ...combo,
              ctrlKey: true,
              shiftKey: true,
              isComposing: false,
              keyCode: 0,
              bubbles: true,
              cancelable: true,
            }),
          ),
        );
      });
      expect(delivered).toEqual([true, true]);
      await expect(input).toBeFocused();
      const outputs = page.getByRole("region", { name: "Terminal screen" });
      await expect(outputs).toHaveCount(1);
      await input.dispatchEvent("compositionend", { data: "", bubbles: true });
      await page.keyboard.press(calibratedExitKey);
      const output = outputs.first();
      await expect(output).toBeFocused();
      expect((await probe()).keys).toBe("");
      await output.press("Enter");
      await page.keyboard.press("Control+Shift+e");
      await expect(outputs).toHaveCount(2);
      await expect(outputs.last()).toHaveAttribute("data-terminal-input-active", "true");
    });
  });
});

async function withKeyboardPane(
  page: Page,
  verify: (probe: Awaited<ReturnType<typeof startCore>>["probe"]) => Promise<void>,
  mode?: "keyboard-events",
) {
  const root = mkdtempSync("/tmp/sigo-keyboard-browser-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "web-host-probe", undefined, mode ? { mode } : {});
    const probe = core.probe;
    await layoutRpc(core.socketPath, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "host-space",
            name: "宿主",
            folder: "",
            tabs: [
              {
                id: "host-tab",
                name: "宿主",
                root: { id: "host-pane", type: "block", content: { terminal: "t7" } },
              },
            ],
          },
        ],
      },
    });
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await local.signIn(page);
    await page.goto(local.href);
    await page.getByRole("region", { name: "Terminal screen" }).press("Enter");
    const input = page.getByRole("textbox", { name: "Terminal input" });
    await expect(input).toBeFocused();
    await verify(probe);
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
}

test("别处把相邻窗格移出布局（分栏折叠），焦点留在剩下的窗格，按键继续进 PTY", async ({ page }) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要真实隔离 core 的 PTY 探针核对按键");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-keyboard-collapse-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "collapse-probe", undefined, {
      extraTerminals: ["right-probe", "other-probe"],
    });
    const { probe, probeExtra, socketPath } = core;
    const [right, other] = core.extraAddresses;
    if (!probeExtra || !right || !other) throw new Error("缺少隔离 core 的相邻 PTY 探针");
    const leaf = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });
    // Same as when Herdr App exits the right-side program on the same core: right pane is removed and the single-child split collapses into one pane.
    const write = async (version: number, tabRoot: object) =>
      expect(
        (
          await layoutRpc(socketPath, "doc.set", {
            version,
            value: {
              spaces: [
                {
                  id: "collapse-space",
                  name: "折叠",
                  folder: "",
                  tabs: [{ id: "collapse-tab", name: "折叠", root: tabRoot }],
                },
              ],
            },
          })
        ).result,
      ).toEqual({ version: version + 1 });
    const split = (rightLeaf: object) => ({
      id: "split",
      type: "row",
      children: [leaf("left", "t7"), rightLeaf],
    });
    await write(0, split(leaf("right", right)));
    local = await startLocalEnvironment({ root, coreSocket: socketPath });
    await local.signIn(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(local.href);
    const pane = (id: string) => page.locator(`[data-layout-pane="${id}"]`);
    await waitForScene(page, { until: "interactive", target: pane("left") });
    const input = (id: string) => pane(id).getByRole("textbox", { name: "Terminal input" });

    // While typing in the left pane, the right pane is removed: focus stays in the left pane and the next key still writes to its PTY.
    await pane("left").locator("canvas").first().click();
    await expect(input("left")).toBeFocused();
    await page.keyboard.type("a");
    await expect.poll(async () => (await probe()).keys).toBe("61");
    await write(1, leaf("left", "t7"));
    await expect(pane("right")).toHaveCount(0);
    await expect(input("left")).toBeFocused();
    await page.keyboard.type("b");
    await expect.poll(async () => (await probe()).keys).toBe("6162");

    // When the currently focused pane itself is removed, focus moves to the remaining pane instead of falling onto the page.
    await write(2, split(leaf("other", other)));
    await pane("other").locator("canvas").first().click();
    await expect(input("other")).toBeFocused();
    await page.keyboard.type("x");
    await expect.poll(async () => (await probeExtra(1)).keys).toBe("78");
    await write(3, leaf("left", "t7"));
    await expect(pane("other")).toHaveCount(0);
    await expect(input("left")).toBeFocused();
    await page.keyboard.type("c");
    await expect.poll(async () => (await probe()).keys).toBe("616263");
    expect((await probeExtra(1)).keys).toBe("78");
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
