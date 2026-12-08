import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  captureScreen,
  cleanUp,
  evidenceDir,
  seedSinglePaneSpace,
  startCore,
} from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

const probeName = "terminal-search-probe";
const screenshot = (name: string) => join(evidenceDir("SIGO-239"), name);

function terminal(page: Page) {
  return {
    output: page.getByRole("region", { name: "Terminal screen" }),
    input: page.getByRole("textbox", { name: "Terminal input" }),
    search: page.getByRole("search", { name: "Search current terminal" }),
    query: page.getByRole("searchbox", { name: "Find terminal content" }),
  };
}

async function checkSearchAxe(search: Locator) {
  const violations = await search.evaluate(async (element) => {
    const { axe } = window as typeof window & {
      axe: { run(context: Element, options: unknown): Promise<{ violations: unknown[] }> };
    };
    return (
      await axe.run(element, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      })
    ).violations;
  });
  expect(violations).toEqual([]);
}

/**
 * Search runs in libghostty inside the parser worker (ADR-0028), and take control goes via the data channel:
 * use the probe's PTY reading as ground truth.
 */
test("browser searches current terminal, wraps matches, and restores input focus", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const root = mkdtempSync("/tmp/sigo-terminal-search-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    // Wraparound assertions use static history; streaming output and generation resets are verified by the test below.
    core = await startCore(join(root, "core"), probeName, undefined, { mode: "history-keys" });
    await seedSinglePaneSpace(core.socketPath);
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript({
      path: createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
    });
    await local.signIn(page);
    await page.goto(local.href);
    await page.getByRole("link", { name: probeName, exact: true }).click();
    const { output, input, search, query } = terminal(page);
    await expect(output.locator("canvas")).toBeVisible();
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    const apple = await page.evaluate(() => /Macintosh/.test(navigator.userAgent));
    const open = apple ? "Meta+f" : "Control+Shift+f";

    await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
    const ordinary = page.getByRole("dialog", { name: "Command palette" }).getByRole("combobox");
    await expect(ordinary).toBeFocused();
    await ordinary.press(open);
    await expect(search).toHaveCount(0);
    await expect(ordinary).toBeFocused();
    await ordinary.press("Escape");

    await output.press(open);
    await expect(search).toHaveCount(0);
    await expect(output).toBeFocused();

    await output.press("Enter");
    await expect(input).toBeFocused();
    // Wait for the PTY to settle to the pane size (leaving core's initial 80x24) so the baseline is not taken before first resize.
    const { probe: readGrid } = core;
    await expect.poll(async () => (await readGrid()).grid).not.toEqual([80, 24]);
    const before = await core.probe();
    if (core.writeOutput) {
      const history = Array.from(
        { length: 90 },
        (_, index) => `HISTORY-${String(index).padStart(3, "0")}`,
      ).join("\r\n");
      core.writeOutput(`\r\n${history}\r\n`);
    }
    await input.press(open);
    await expect(query).toBeFocused();
    await expect(search.getByRole("status")).toHaveText(
      "Search the current terminal's screen and loaded history",
    );
    await query.fill("keys[");
    await expect(search.getByRole("status")).toHaveText("Item 1 of 1");
    await query.fill("history-00");
    await expect(search.getByRole("status")).toHaveText("Item 1 of 10");
    await query.press("Shift+Enter");
    await expect(search.getByRole("status")).toHaveText("Item 10 of 10");
    await query.press("Enter");
    await expect(search.getByRole("status")).toHaveText("Item 1 of 10");
    if (apple) {
      await query.press("Meta+Shift+g");
      await expect(search.getByRole("status")).toHaveText("Item 10 of 10");
      await query.press("Meta+g");
      await expect(search.getByRole("status")).toHaveText("Item 1 of 10");
    }

    const exact = search.getByRole("button", { name: "Match case" });
    await exact.click();
    await expect(exact).toHaveAttribute("aria-pressed", "true");
    await expect(search.getByRole("status")).toHaveText("No matches");
    await query.fill("HISTORY-00");
    await expect(search.getByRole("status")).toHaveText("Item 1 of 10");
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    await checkSearchAxe(search);
    await page.screenshot({
      path: screenshot("search-web-matches.light.png"),
    });

    if (core.writeOutput) {
      await query.fill("OUTPUT-LATER");
      await expect(search.getByRole("status")).toHaveText("No matches");
      core.writeOutput("\r\nOUTPUT-LATER\r\n");
      await expect(search.getByRole("status")).toHaveText("Item 1 of 1");
    }

    await query.press("Escape");
    await expect(search).toHaveCount(0);
    await expect(input).toBeFocused();
    await input.press("x");
    await expect
      .poll(core.probe)
      .toMatchObject({ keys: `${before.keys}78`, grid: before.grid, pid: before.pid });
    await test.info().attach("Web 搜索前后的 PTY 与接管探针", {
      body: JSON.stringify({ before, after: await core.probe() }),
      contentType: "application/json",
    });

    // Fixture-injected history does not enter reconnect snapshots; with a real core, rebuild the same visual state on the new view.
    if (core.writeOutput) return;
    const view = output.locator("[data-terminal-view]");
    const lightView = await view.elementHandle({ timeout: 5_000 });
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expect.poll(() => lightView.evaluate((element) => element.isConnected)).toBe(false);
    await expect(view.locator("canvas")).toBeVisible();
    await page.getByRole("button", { name: "Search current terminal" }).click();
    await expect(query).toBeEditable();
    await exact.click();
    await query.fill("HISTORY-00");
    await expect(search.getByRole("status")).toHaveText("Item 1 of 10");
    await checkSearchAxe(search);
    await page.screenshot({
      path: screenshot("search-web-matches.dark.png"),
    });
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("desktop native find shortcut opens search once and restores terminal focus @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !process.env.SIGO_TEST_HC,
    "需要 Electron 图形会话和真实隔离 core",
  );
  test.setTimeout(60_000);
  const root = mkdtempSync("/tmp/sigo-desktop-search-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(join(root, "core"), probeName, undefined, { mode: "search-history" });
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: core.socketPath } });
    const page = await app.firstWindow();
    await page.getByRole("link", { name: probeName, exact: true }).click();
    const { output, input, search, query } = terminal(page);
    await expect(output.locator("canvas")).toBeVisible();
    await output.focus();
    await nativeKey(app, "Enter");
    await expect(input).toBeFocused();
    // Wait for the PTY to settle to the pane size (leaving core's initial 80x24) so the baseline is not taken before first resize.
    const { probe: readGrid } = core;
    await expect.poll(async () => (await readGrid()).grid).not.toEqual([80, 24]);
    const before = await core.probe();
    await nativeKey(app, "F", process.platform === "darwin" ? ["meta"] : ["control", "shift"], 2);
    await expect(search).toHaveCount(1);
    await expect(query).toBeFocused();
    const status = search.getByRole("status");
    await query.fill("0000 needle-page");
    await expect(status).toHaveText("Item 1 of 1");
    await expect(query).toHaveValue("0000 needle-page");
    await page.screenshot({ path: screenshot("search-desktop-matches.png") });
    await query.fill("needle-page");
    // All matches are local in libghostty-vt (SIGO-287): no pagination suffix.
    await expect(status).toHaveText("Item 1 of 1004");
    await expect(search.getByRole("button", { name: "Next match" })).toBeEnabled();
    await page.screenshot({ path: join(evidenceDir("SIGO-242"), "search-desktop-large.png") });
    if (process.platform === "darwin") {
      await nativeKey(app, "G", ["meta", "shift"]);
      await expect(status).toHaveText(/^Item 1004 of 1004/);
      await nativeKey(app, "G", ["meta"]);
      await expect(status).toHaveText(/^Item 1 of 1004/);
    }
    await nativeKey(app, "Escape");
    await expect(search).toHaveCount(0);
    await expect(input).toBeFocused();
    await nativeKey(app, "X");
    await expect
      .poll(core.probe)
      .toMatchObject({ keys: `${before.keys}78`, grid: before.grid, pid: before.pid });
    await test.info().attach("原生快捷键前后的 PTY 探针", {
      body: JSON.stringify({ before, after: await core.probe() }, null, 2),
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

test("local VT: returns all 1004 matches, wraps around ends, and scrolls active match into view", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const root = mkdtempSync("/tmp/sigo-local-search-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), probeName, undefined, { mode: "search-history" });
    await seedSinglePaneSpace(core.socketPath);
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript({
      path: createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
    });
    const screen = await captureScreen(page);
    await local.signIn(page);
    await page.goto(local.href);
    await page.getByRole("link", { name: probeName, exact: true }).click();
    const { output, query, search } = terminal(page);
    await expect(output.locator("canvas")).toBeVisible();
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    // Wait for the PTY to settle to the pane size (leaving core's initial 80x24) so the baseline is not taken before first resize.
    const { probe: readGrid } = core;
    await expect.poll(async () => (await readGrid()).grid).not.toEqual([80, 24]);
    const before = await core.probe();
    await page.getByRole("button", { name: "Search current terminal" }).click({ timeout: 5000 });
    await expect(query).toBeEditable();
    core.writeOutput?.(
      Array.from(
        { length: 1004 },
        (_, index) =>
          `${String(index).padStart(4, "0")} ${index ? "NEEDLE-PAGE" : "needle-page"}\r\n`,
      ).join(""),
    );
    const status = search.getByRole("status");
    await query.fill("needle-page");
    // All matches are local: no pagination and no "loaded on the current page" suffix.
    await expect(status).toHaveText("Item 1 of 1004");
    const latestFirst = Date.now();
    await query.press("Shift+Enter");
    await expect(status).toHaveText("Item 1004 of 1004");
    // Oldest match is deep in local history: viewport scrolls there and renderer draws history lines paged back in.
    await expect.poll(screen).toContain("0000 needle-page");
    const revealMs = Date.now() - latestFirst;
    await checkSearchAxe(search);
    await page.screenshot({ path: join(evidenceDir("SIGO-287"), "search-local-large.light.png") });
    await query.press("Enter");
    await expect(status).toHaveText("Item 1 of 1004");
    await expect.poll(screen).toContain("1003 NEEDLE-PAGE");
    await query.press("Shift+Enter");
    for (const index of [1003, 1002, 1001, 1000]) {
      await query.press("Shift+Enter");
      await expect(status).toHaveText(`Item ${index} of 1004`);
    }
    await expect.poll(screen).toContain("0003 NEEDLE-PAGE");
    await search.getByRole("button", { name: "Match case" }).click();
    await expect(status).toHaveText("Item 1 of 1");
    await expect.poll(screen).toContain("0000 needle-page");
    await query.press("Escape");
    await expect(search).toHaveCount(0);
    expect(await core.probe()).toEqual(before);
    await test.info().attach("本地搜索前后的 PTY 探针与滚到最旧匹配的耗时", {
      body: JSON.stringify({ before, after: await core.probe(), revealMs }),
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

test("local VT: keeps active match during streaming output, waits during synchronized output, and re-searches after screen clear", async ({
  page,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要真实隔离 core 的同步输出和清屏");
  test.setTimeout(30_000);
  const root = mkdtempSync("/tmp/sigo-local-search-display-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), probeName, undefined, { mode: "search-history" });
    await seedSinglePaneSpace(core.socketPath);
    const probe = core.probe;
    // Core's initial PTY size, read before any page attaches (the probe socket appears once its program starts).
    await expect
      .poll(() =>
        probe().then(
          () => true,
          () => false,
        ),
      )
      .toBe(true);
    const initial = (await probe()).grid;
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await page.setViewportSize({ width: 1440, height: 900 });
    const screen = await captureScreen(page);
    await local.signIn(page);
    await page.goto(local.href);
    await page.getByRole("link", { name: probeName, exact: true }).click();
    const { output, query, search } = terminal(page);
    await expect(output.locator("canvas")).toBeVisible();
    // Wait for the PTY to leave core's initial size (SIGO-305): the page takes control at its pane size after the first paint.
    await expect.poll(async () => (await probe()).grid).not.toEqual(initial);
    const before = await probe();
    await page.getByRole("button", { name: "Search current terminal" }).press("Enter");
    await expect(query).toBeEditable();
    const status = search.getByRole("status");

    await query.fill("needle-page");
    await expect(status).toHaveText("Item 1 of 1004");
    await query.press("Enter");
    await expect(status).toHaveText("Item 2 of 1004");
    // Output that only updates title and moves cursor one cell: re-search stays on the same item.
    core.update("q");
    await expect.poll(probe).toMatchObject({ keys: `${before.keys}71` });
    await page.waitForTimeout(500);
    await expect(status).toHaveText("Item 2 of 1004");
    await query.press("Enter");
    await expect(status).toHaveText("Item 3 of 1004");

    // During synchronized output (DEC 2026), SAB is not published; search waits for the screen to catch up instead of matching text not yet rendered.
    core.update("s");
    await expect.poll(probe).toMatchObject({ keys: `${before.keys}7173` });
    await query.fill("SYNC-ONLY");
    await expect(status).toHaveText(/^(Waiting for the terminal screen to update…|Item 1 of 1)$/);
    const waited = await status.textContent();
    core.update("e");
    await expect(status).toHaveText("Item 1 of 1");
    await expect.poll(screen).toContain("SYNC-ONLY");

    // Clear history and screen: local history cache is invalidated and results update to the new screen.
    await query.fill("needle-page");
    await expect(status).toHaveText(/^Item 1 of 100[34]$/);
    core.update("r");
    await expect.poll(probe).toMatchObject({ tick: 16 });
    await expect(status).toHaveText("Item 1 of 1");
    await expect.poll(screen).toContain("REFRESHED NEEDLE-PAGE");
    await query.press("Escape");
    await expect(search).toHaveCount(0);
    const after = await probe();
    expect(after).toMatchObject({
      keys: `${before.keys}71736572`,
      grid: before.grid,
      pid: before.pid,
    });
    await test.info().attach("本地搜索：同步输出与清屏前后的 PTY 探针", {
      body: JSON.stringify({ before, after, waited }),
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
