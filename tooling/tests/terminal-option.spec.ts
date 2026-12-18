import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { cleanUp, evidenceDir, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import { startLocalEnvironment } from "./local-environment.ts";

// Keep platform gating in beforeEach rather than at file scope so Playwright's cross-OS sharding
// sees the same active test count during Linux discovery and macOS e2e-real-core runs.
test.beforeEach(() => {
  test.skip(
    process.platform !== "darwin" || !process.env.SIGO_TEST_HC,
    "Requires macOS and an isolated real core.",
  );
});

async function terminalInput(page: Page, name: string) {
  await page.getByRole("link", { name, exact: true }).click();
  const output = page.getByRole("region", { name: "Terminal screen" });
  await expect(output).toBeVisible();
  await expect(page.getByText("Observing · type to take control")).toBeVisible();
  await output.press("Enter");
  const input = page.getByRole("textbox", { name: "Terminal input" });
  await expect(input).toBeFocused();
  return input;
}

test("macOS Web Option preferences save via keyboard and show side-limitation notice", async ({
  page,
  browserName,
}) => {
  const root = mkdtempSync("/tmp/sigo-option-settings-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  try {
    core = await startCore(join(root, "core"), "option-settings-probe");
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await local.signIn(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript({
      path: createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
    });
    await page.goto(`${local.href}?settings=keyboard`);
    const settings = page.getByRole("dialog", { name: "Settings" });
    const option = settings.getByRole("button", { name: /^Option key:/ });
    await expect(option).toHaveAccessibleName("Option key: Both sides native");
    await expect(option).toHaveAccessibleDescription(
      "Left and right Option are not told apart yet",
    );
    await option.press("Enter");
    const menu = page.getByRole("menu");
    const choice = (name: string) => menu.getByRole("menuitemradio", { name });
    await expect(choice("Both sides native")).toHaveAttribute("aria-checked", "true");
    await expect(choice("Left side only as Alt")).toBeDisabled();
    await expect(choice("Right side only as Alt")).toBeDisabled();
    await expect(menu).toContainText("Press each Option key once in a terminal.");
    // The open menu hides the rest of the dialog from the accessibility tree, so capture the page.
    await page.screenshot({
      path: join(evidenceDir("SIGO-234"), `option-limited-${browserName}.png`),
    });
    await choice("Both sides as Alt").press("Enter");
    await expect(option).toHaveAccessibleName("Option key: Both sides as Alt");
    await page.reload();
    await expect(option).toHaveAccessibleName("Option key: Both sides as Alt");
    await page.screenshot({
      path: join(evidenceDir("SIGO-234"), `option-settings-${browserName}.png`),
    });

    const violations = await settings.evaluate(async (element) => {
      const axe: unknown = Reflect.get(window, "axe");
      if (!axe || typeof axe !== "object" || !("run" in axe) || typeof axe.run !== "function")
        throw new Error("axe 未载入");
      const result: unknown = await Reflect.apply(axe.run, axe, [
        element,
        { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } },
      ]);
      if (!result || typeof result !== "object" || !("violations" in result))
        throw new Error("axe 未返回结果");
      return result.violations;
    });
    expect(violations).toEqual([]);
    expect((await core.probe()).keys).toBe("");
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

for (const enhanced of [false, true]) {
  test(`macOS Web 注入经真实 PTY 保留 ${enhanced ? "Kitty 按键" : "原生字符和六项编辑输入"}`, async ({
    page,
    browserName,
  }) => {
    const root = mkdtempSync("/tmp/sigo-option-web-");
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
    try {
      const name = "option-web-probe";
      core = await startCore(
        join(root, "core"),
        name,
        undefined,
        enhanced ? { mode: "keyboard-events" } : {},
      );
      const probe = core.probe;
      local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      await local.signIn(page);
      await page.goto(local.href);
      const input = await terminalInput(page, name);
      await page.keyboard.press("a");
      await expect
        .poll(async () => (await probe()).keys)
        .toBe(enhanced ? "1b5b3937751b5b39373b313a3375" : "61");
      const before = await probe();
      const press = async (key: string, code: string, modifier: "altKey" | "metaKey") => {
        const event = { key, code, [modifier]: true, bubbles: true, cancelable: true };
        await input.dispatchEvent("keydown", event);
        await input.dispatchEvent("keyup", event);
      };
      await press("œ", "KeyO", "altKey");
      if (!enhanced) {
        for (const key of ["ArrowLeft", "ArrowRight", "Backspace"]) await press(key, key, "altKey");
        for (const key of ["ArrowLeft", "ArrowRight", "Backspace"])
          await press(key, key, "metaKey");
      }
      const keys = enhanced ? "1b5b3131313b33751b5b3131313b333a3375" : "c5931b621b6617010515";
      await expect.poll(async () => (await probe()).keys).toBe(before.keys + keys);
      const after = await probe();
      expect(after.pid).toBe(before.pid);
      expect(after.grid).toEqual(before.grid);
      writeFileSync(
        join(
          evidenceDir("SIGO-234"),
          `option-web-${browserName}-${enhanced ? "kitty" : "legacy"}.json`,
        ),
        JSON.stringify({ before, after }, null, 2),
      );
    } finally {
      await cleanUp(
        () => local?.dispose(),
        () => core?.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });
}

test("macOS Electron 主进程注入的 Option 编辑键到达真实 PTY @desktop", async () => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "需要已持设备锁的 Electron 图形会话");
  test.setTimeout(60_000);
  const root = mkdtempSync("/tmp/sigo-option-desktop-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    const name = "option-desktop-probe";
    core = await startCore(join(root, "core"), name);
    await seedSinglePaneSpace(core.socketPath);
    const probe = core.probe;
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: core.socketPath } });
    const page = await app.firstWindow({ timeout: 10_000 });
    await page.getByRole("link", { name, exact: true }).click({ timeout: 10_000 });
    await page.getByRole("region", { name: "Terminal screen" }).focus({ timeout: 10_000 });
    await nativeKey(app, "Enter");
    await expect(page.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    await page.keyboard.press("a");
    await expect.poll(async () => (await probe()).keys).toBe("61");
    const before = await probe();
    await nativeKey(app, "Backspace", ["alt"]);
    await expect.poll(async () => (await probe()).keys).toBe(`${before.keys}17`);
    const after = await probe();
    expect(after.pid).toBe(before.pid);
    expect(after.grid).toEqual(before.grid);
    writeFileSync(
      join(evidenceDir("SIGO-234"), "option-electron-legacy.json"),
      JSON.stringify({ before, after }, null, 2),
    );
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
