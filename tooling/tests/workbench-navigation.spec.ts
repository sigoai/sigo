import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { cleanUp, evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import { startLocalEnvironment } from "./local-environment.ts";

// Distinguish the source pane, adjacent pane, and another tab using real PTYs. Cache handoff is verified separately by the existing four-pane case.
async function navigationCore(
  root: string,
  { deferRight = false, emptySource = false, tabNames = ["起点", "末尾"] } = {},
) {
  const core = await startCore(join(root, "core"), "nav-left", undefined, {
    extraTerminals: ["nav-right", "nav-last"],
  });
  try {
    const [right, last] = core.extraAddresses;
    if (!right || !last || !core.probeExtra) throw new Error("隔离 core 缺少导航探针");
    const { probe, probeExtra } = core;
    const pane = (id: string, terminal: string | undefined) => ({
      id,
      type: "block",
      ...(terminal && { content: { terminal } }),
    });
    async function writeLayout(version: number, rightAddress: string | undefined, single = false) {
      const leftPane = pane("nav-left", emptySource ? undefined : "t7");
      const layout = await layoutRpc(core.socketPath, "doc.set", {
        version,
        value: {
          spaces: [
            {
              id: "nav-space",
              name: "导航验收",
              folder: "",
              tabs: [
                {
                  id: "nav-first",
                  name: tabNames[0],
                  root: single
                    ? leftPane
                    : {
                        id: "nav-row",
                        type: "row",
                        children: [leftPane, pane("nav-right", rightAddress)],
                      },
                },
                ...tabNames.slice(1, -1).map((name, index) => ({
                  id: `nav-extra-${index}`,
                  name,
                  root: pane(`nav-extra-pane-${index}`, undefined),
                })),
                { id: "nav-last", name: tabNames.at(-1), root: pane("nav-destination", last) },
              ],
            },
          ],
        },
      });
      expect(layout.result).toEqual({ version: version + 1 });
    }
    await writeLayout(0, deferRight ? undefined : right);
    return {
      core,
      addRight: () => writeLayout(1, right),
      removeRight: () => writeLayout(1, undefined, true),
      rightAddress: right,
      lastAddress: last,
      left: probe,
      right: () => probeExtra(0),
      last: () => probeExtra(1),
    };
  } catch (error) {
    await core.stop();
    throw error;
  }
}

const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true });

function paneByTitle(page: Page, title: string) {
  return page.locator('[data-slot="pane-card"]:visible').filter({
    has: page.locator('[data-slot="pane-title"]', { hasText: title }),
  });
}

async function searchAction(page: Page, label: string) {
  await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByPlaceholder("Search or run a command").fill(label);
  return palette.getByRole("option", { name: new RegExp(`^${label}(?:\\s|$)`) });
}

test("Web 保留浏览器切标签键，命令面板选中实际末尾标签", async ({ page }, testInfo) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要隔离的真实 hc");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-nav-web-");
  let fixture: Awaited<ReturnType<typeof navigationCore>> | undefined;
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  try {
    fixture = await navigationCore(root);
    const { core, left, last } = fixture;
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await local.signIn(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(local.href);
    const leftOutput = paneByTitle(page, "nav-left").getByRole("region", {
      name: "Terminal screen",
    });
    await expect(leftOutput).toBeVisible();
    const original = { left: await left(), last: await last() };
    await leftOutput.press("Enter");
    const input = paneByTitle(page, "nav-left").getByRole("textbox", { name: "Terminal input" });
    await expect(input).toBeFocused();
    const browserDefault = await input.evaluate((element) =>
      ["keydown", "keyup"].map((type) =>
        element.dispatchEvent(
          new KeyboardEvent(type, {
            key: "Tab",
            code: "Tab",
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        ),
      ),
    );
    expect(browserDefault).toEqual([true, true]);
    await expect(tab(page, "起点")).toHaveAttribute("aria-selected", "true");
    await page.keyboard.type("A");
    await expect.poll(async () => (await left()).keys).toBe("41");

    const missing = await searchAction(page, "Select tab 3");
    await expect(missing).toHaveAttribute("aria-disabled", "true");
    await expect(missing).toContainText("No tab at this position");
    await page.screenshot({ path: join(evidenceDir("SIGO-237"), "web-missing-tab.png") });
    // Esc clears the query first, then closes the palette (ADR-0065).
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeHidden();
    await (await searchAction(page, "Select last tab")).click();
    await expect(tab(page, "末尾")).toHaveAttribute("aria-selected", "true");
    const destination = paneByTitle(page, "nav-last").getByRole("region", {
      name: "Terminal screen",
    });
    await expect(destination).toBeFocused();
    await destination.press("Enter");
    await page.keyboard.type("B");
    await expect.poll(async () => (await last()).keys).toBe("42");
    const actual = { left: await left(), last: await last() };
    expect(actual.left).toMatchObject({ pid: original.left.pid, keys: "41" });
    expect(actual.last).toMatchObject({ pid: original.last.pid, keys: "42" });
    await testInfo.attach("隔离 PTY", { body: JSON.stringify({ original, actual }) });
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => fixture?.core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("the tab strip scrolls in a narrow window while Create remains visible", async ({ page }) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要隔离的真实 hc");
  const root = mkdtempSync("/tmp/sigo-tab-width-");
  let fixture: Awaited<ReturnType<typeof navigationCore>> | undefined;
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  try {
    fixture = await navigationCore(root, {
      tabNames: [
        "第一个标签的完整名称用于验证标签栏宽度",
        "第二个标签的完整名称用于验证标签栏宽度",
        "第三个标签的完整名称用于验证标签栏宽度",
        "最后一个标签的完整名称用于验证横向滚动",
      ],
    });
    local = await startLocalEnvironment({ root, coreSocket: fixture.core.socketPath });
    await local.signIn(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(local.href);

    const tabBar = page.getByRole("region", { name: "Tab bar" });
    const tabs = tabBar.getByRole("tablist");
    const add = tabBar.getByRole("button", { name: "Create", exact: true });
    await expect(add).toBeInViewport({ ratio: 1 });
    const tabsBox = await tabs.boundingBox();
    const addBox = await add.boundingBox();
    if (!tabsBox || !addBox) throw new Error("Missing tab list or Create button");
    expect(addBox.x - (tabsBox.x + tabsBox.width)).toBeLessThan(16);
    expect(await tabs.evaluate((element) => element.scrollWidth)).toBe(
      await tabs.evaluate((element) => element.clientWidth),
    );

    await page.setViewportSize({ width: 420, height: 900 });
    await expect
      .poll(() => tabs.evaluate((element) => element.scrollWidth - element.clientWidth))
      .toBeGreaterThan(0);
    await tabs.getByRole("tab").last().scrollIntoViewIfNeeded();
    expect(await tabs.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
    await expect(add).toBeInViewport({ ratio: 1 });
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => fixture?.core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("macOS tab shortcuts restore pane input and skip unavailable tabs @desktop", async () => {
  const testInfo = test.info();
  test.skip(
    process.platform !== "darwin" ||
      process.env.SIGO_TEST_DESKTOP !== "1" ||
      !process.env.SIGO_TEST_HC,
    "需要 macOS Electron 图形会话和隔离的真实 hc",
  );
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-nav-desktop-");
  let fixture: Awaited<ReturnType<typeof navigationCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    fixture = await navigationCore(root);
    const { core, left, right, last } = fixture;
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: core.socketPath } });
    const page = await app.firstWindow();
    await page.reload();
    const leftOutput = paneByTitle(page, "nav-left").getByRole("region", {
      name: "Terminal screen",
    });
    await expect(leftOutput).toBeVisible();
    const original = { left: await left(), right: await right(), last: await last() };
    await leftOutput.press("Enter");
    await page.keyboard.type("A");
    await expect.poll(async () => (await left()).keys).toBe("41");
    const menu = () =>
      app?.evaluate(({ Menu }) => {
        const menu = Menu.getApplicationMenu();
        return ["select-tab-3", "select-last-tab"].map((id) => menu?.getMenuItemById(id)?.enabled);
      });
    await expect.poll(menu).toEqual([false, true]);
    await nativeKey(app, "3", ["meta"]);
    await expect(tab(page, "起点")).toHaveAttribute("aria-selected", "true");
    await nativeKey(app, "Right", ["meta", "alt"]);
    const rightInput = paneByTitle(page, "nav-right").getByRole("textbox", {
      name: "Terminal input",
    });
    const lastInput = paneByTitle(page, "nav-last").getByRole("textbox", {
      name: "Terminal input",
    });
    await expect(rightInput).toBeFocused();
    await page.keyboard.type("B");
    await expect.poll(async () => (await right()).keys).toBe("42");

    await nativeKey(app, "2", ["meta"]);
    await expect(lastInput).toBeFocused();
    await page.keyboard.type("C");
    await expect.poll(async () => (await last()).keys).toBe("43");
    await nativeKey(app, "1", ["meta"]);
    await expect(rightInput).toBeFocused();
    await page.keyboard.type("D");
    await expect.poll(async () => (await right()).keys).toBe("4244");

    await nativeKey(app, "Tab", ["control"]);
    await expect(lastInput).toBeFocused();
    await nativeKey(app, "Tab", ["control", "shift"]);
    await expect(rightInput).toBeFocused();

    await nativeKey(app, "P", ["meta", "shift"]);
    const palette = page.getByRole("dialog", { name: "Command palette" });
    // Cmd+Shift+P opens the Commands Scope (ADR-0065), whose field asks for Commands only.
    const search = palette.getByPlaceholder("Search Commands");
    await search.fill("Previous pane");
    await expect(palette.getByRole("option", { name: /^Previous pane/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await search.press("Enter");
    await expect(
      paneByTitle(page, "nav-left").getByRole("textbox", { name: "Terminal input" }),
    ).toBeFocused();
    await nativeKey(app, "9", ["meta"]);
    await expect(tab(page, "末尾")).toHaveAttribute("aria-selected", "true");
    await expect(lastInput).toBeFocused();
    await page.keyboard.type("E");
    await expect.poll(async () => (await last()).keys).toBe("4345");
    await expect.poll(menu).toEqual([false, false]);
    await page.screenshot({ path: join(evidenceDir("SIGO-237"), "desktop-last-tab.png") });

    await nativeKey(app, "1", ["meta"]);
    await expect(paneByTitle(page, "nav-left").getByRole("textbox")).toBeFocused();
    await nativeKey(app, "Right", ["meta", "alt"]);
    await expect(rightInput).toBeFocused();
    await nativeKey(app, "2", ["meta"]);
    await expect(lastInput).toBeFocused();
    await fixture.removeRight();
    await expect(
      page.locator('.workbench-tree[data-scene-tab="nav-last"]:visible'),
    ).toHaveAttribute("data-scene-layout", "2");
    await nativeKey(app, "1", ["meta"]);
    const leftInput = paneByTitle(page, "nav-left").getByRole("textbox", {
      name: "Terminal input",
    });
    await expect(leftInput).toBeFocused();
    await expect(paneByTitle(page, "nav-right")).toHaveCount(0);
    await page.keyboard.type("F");
    await expect.poll(async () => (await left()).keys).toBe("4146");
    const actual = { left: await left(), right: await right(), last: await last() };
    expect(actual.left).toMatchObject({ pid: original.left.pid, keys: "4146" });
    expect(actual.right).toMatchObject({ pid: original.right.pid, keys: "4244" });
    expect(actual.last).toMatchObject({ pid: original.last.pid, keys: "4345" });
    await testInfo.attach("Isolated PTY", { body: JSON.stringify({ original, actual }) });
  } finally {
    await cleanUp(
      () => app?.close(),
      () => fixture?.core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
